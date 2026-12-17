import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket, WebSocketServer } from "ws";
import {
  BRAND_NAME,
  BridgeHelloSchema,
  BridgePingSchema,
  PACKAGE_NAME,
  PROTOCOL_VERSION,
  RpcResponseSchema,
  type AuthMode,
  type RpcRequest,
} from "@byswift/devtools-protocol";
import { getPairingCode } from "./config.js";

export interface BridgeOptions {
  host: string;
  port: number;
  token?: string;
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ExtensionNotConnectedError extends Error {
  constructor() {
    super("bySwift DevTools Chrome extension is not connected to the local bridge.");
    this.name = "ExtensionNotConnectedError";
  }
}

export class BridgeRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "BridgeRpcError";
    this.code = code;
    this.data = data;
  }
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export class ExtensionBridge {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly token?: string;
  private readonly pairingCode?: string;
  private readonly authMode: AuthMode;

  private httpServer: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private activeSocket: WebSocket | null = null;
  private extensionVersion: string | null = null;
  private extensionId: string | null = null;
  private connectedSince: number | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<string | number, PendingRpc>();

  constructor(options: BridgeOptions) {
    this.host = options.host;
    this.requestedPort = options.port;
    const trimmedToken = options.token?.trim();
    this.token = trimmedToken ? trimmedToken : undefined;
    this.pairingCode = this.token ? getPairingCode(this.token) : undefined;
    this.authMode = this.token ? "token" : "auto";
  }

  getPort(): number {
    if (this.httpServer) {
      const addr = this.httpServer.address() as AddressInfo | null;
      if (addr && typeof addr.port === "number") {
        return addr.port;
      }
    }
    return this.requestedPort;
  }

  isConnected(): boolean {
    return this.activeSocket !== null && this.activeSocket.readyState === WebSocket.OPEN;
  }

  private verifyToken(candidate?: string): boolean {
    if (!this.token) {
      return true;
    }
    if (!candidate) {
      return false;
    }
    const trimmed = candidate.trim();
    if (safeEqualString(trimmed, this.token)) {
      return true;
    }
    return Boolean(
      this.pairingCode && safeEqualString(trimmed.toUpperCase(), this.pairingCode)
    );
  }

  async start(): Promise<void> {
    if (this.httpServer) {
      return;
    }

    this.httpServer = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        const body = JSON.stringify({
          ok: true,
          brand: BRAND_NAME,
          package: PACKAGE_NAME,
          protocolVersion: PROTOCOL_VERSION,
          authMode: this.authMode,
          extensionConnected: this.isConnected(),
          extensionId: this.extensionId,
          extensionVersion: this.extensionVersion,
          connectedSince: this.connectedSince,
        });
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        });
        res.end(body);
        return;
      }
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    });

    this.wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });

    this.httpServer.on("upgrade", (req, socket, head) => {
      const origin = req.headers.origin;
      // CSWSH protection: if an Origin header is present, ONLY allow chrome-extension:// origins.
      if (typeof origin === "string" && !origin.toLowerCase().startsWith("chrome-extension://")) {
        console.error(`[bySwift bridge] Rejected WebSocket upgrade from origin: ${origin}`);
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wss?.handleUpgrade(req, socket, head, (ws) => {
        this.handleConnection(ws);
      });
    });

    await new Promise<void>((resolve, reject) => {
      const srv = this.httpServer!;
      srv.once("error", reject);
      srv.listen(this.requestedPort, this.host, () => {
        srv.removeListener("error", reject);
        resolve();
      });
    });

    const modeDesc =
      this.authMode === "auto"
        ? "zero-config auto-connect, chrome-extension:// origin-locked"
        : `token-protected (pairing code: ${this.pairingCode})`;
    console.error(`[bySwift bridge] Listening on ws://${this.host}:${this.getPort()} (${modeDesc})`);
  }

  private handleConnection(ws: WebSocket): void {
    let authenticated = false;

    const authTimeout = setTimeout(() => {
      if (!authenticated) {
        ws.close(4001, "Handshake timeout");
      }
    }, 5000);

    ws.on("message", (rawData) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawData.toString("utf8"));
      } catch {
        if (!authenticated) {
          ws.close(4002, "Invalid JSON");
        }
        return;
      }

      if (!authenticated) {
        const hello = BridgeHelloSchema.safeParse(parsed);
        if (!hello.success || !this.verifyToken(hello.data.token)) {
          clearTimeout(authTimeout);
          console.error("[bySwift bridge] Extension handshake failed: invalid pairing token");
          ws.close(4001, "Invalid pairing token");
          return;
        }

        authenticated = true;
        clearTimeout(authTimeout);

        if (this.activeSocket && this.activeSocket !== ws) {
          this.activeSocket.close(4000, "Replaced by newer extension connection");
        }

        this.activeSocket = ws;
        this.extensionId = hello.data.extensionId ?? null;
        this.extensionVersion = hello.data.extensionVersion ?? null;
        this.connectedSince = Date.now();

        ws.send(
          JSON.stringify({
            type: "welcome",
            protocolVersion: PROTOCOL_VERSION,
            authMode: this.authMode,
            ...(this.token ? { token: this.token } : {}),
            brand: BRAND_NAME,
            package: PACKAGE_NAME,
          })
        );

        console.error(
          `[bySwift bridge] Extension connected (id=${this.extensionId ?? "unknown"}, v=${this.extensionVersion ?? "unknown"}, mode=${this.authMode})`
        );
        return;
      }

      const ping = BridgePingSchema.safeParse(parsed);
      if (ping.success) {
        ws.send(JSON.stringify({ type: "pong", ts: ping.data.ts }));
        return;
      }

      const rpcRes = RpcResponseSchema.safeParse(parsed);
      if (rpcRes.success) {
        const pending = this.pending.get(rpcRes.data.id);
        if (!pending) {
          return;
        }
        this.pending.delete(rpcRes.data.id);
        clearTimeout(pending.timer);

        if (rpcRes.data.error) {
          pending.reject(
            new BridgeRpcError(
              rpcRes.data.error.code,
              rpcRes.data.error.message,
              rpcRes.data.error.data
            )
          );
        } else {
          pending.resolve(rpcRes.data.result);
        }
      }
    });

    ws.on("close", () => {
      clearTimeout(authTimeout);
      if (this.activeSocket === ws) {
        this.activeSocket = null;
        this.extensionId = null;
        this.extensionVersion = null;
        this.connectedSince = null;
        this.rejectAllPending("Extension disconnected from local bridge");
        console.error("[bySwift bridge] Extension disconnected");
      }
    });

    ws.on("error", (err) => {
      console.error(`[bySwift bridge] WebSocket error: ${err.message}`);
    });
  }

  private rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${entry.method} failed: ${reason}`));
      this.pending.delete(id);
    }
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000
  ): Promise<T> {
    if (!this.isConnected() || !this.activeSocket) {
      throw new ExtensionNotConnectedError();
    }

    const id = this.nextRequestId++;
    const payload: RpcRequest = {
      jsonrpc: "2.0",
      id,
      method,
      params,
    };

    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC call '${method}' timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        method,
        resolve: (val) => resolve(val as T),
        reject,
        timer,
      });

      try {
        this.activeSocket!.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async stop(): Promise<void> {
    this.rejectAllPending("Bridge shutting down");

    if (this.activeSocket) {
      try {
        this.activeSocket.close(1001, "Server shutting down");
      } catch {
        // ignore
      }
      this.activeSocket = null;
    }

    if (this.wss) {
      await new Promise<void>((resolve) => {
        this.wss!.close(() => resolve());
      });
      this.wss = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer!.close(() => resolve());
      });
      this.httpServer = null;
    }
  }
}
