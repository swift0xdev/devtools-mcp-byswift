import type { AuthMode, RpcRequest } from "@byswift/devtools-protocol";

let socket: WebSocket | null = null;
let currentPort = 47923;
let currentToken = "";
let currentExtensionVersion = "0.1.0";
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let manualReconnect = false;

function reportStatus(
  connected: boolean,
  connecting: boolean,
  authMode: AuthMode = "auto",
  lastError?: string,
  fullToken?: string
): void {
  void chrome.runtime
    .sendMessage({
      target: "background",
      type: "OFFSCREEN_STATUS",
      connected,
      connecting,
      authMode,
      lastError,
      fullToken,
    })
    .catch(() => undefined);
}

function clearTimers(): void {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect(): void {
  if (reconnectTimer) {
    return;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWebSocket();
  }, 2000);
}

function connectWebSocket(): void {
  clearTimers();
  if (socket) {
    manualReconnect = true;
    try {
      socket.close(1000, "Reconnecting");
    } catch {
      // ignore
    }
    socket = null;
  }

  manualReconnect = false;
  reportStatus(false, true, currentToken ? "token" : "auto");

  const wsUrl = `ws://127.0.0.1:${currentPort}`;
  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl);
  } catch (err) {
    reportStatus(false, false, "auto", err instanceof Error ? err.message : String(err));
    scheduleReconnect();
    return;
  }

  socket = ws;
  let welcomed = false;

  ws.addEventListener("open", () => {
    try {
      ws.send(
        JSON.stringify({
          type: "hello",
          ...(currentToken ? { token: currentToken } : {}),
          extensionId: chrome.runtime.id,
          extensionVersion: currentExtensionVersion,
          browserUserAgent: navigator.userAgent,
        })
      );
    } catch (err) {
      reportStatus(
        false,
        false,
        currentToken ? "token" : "auto",
        err instanceof Error ? err.message : String(err)
      );
    }
  });

  ws.addEventListener("message", (event) => {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(String(event.data)) as Record<string, unknown>;
    } catch {
      return;
    }

    if (data.type === "welcome") {
      welcomed = true;
      const authMode: AuthMode = data.authMode === "token" ? "token" : "auto";
      const fullToken = typeof data.token === "string" ? data.token : undefined;
      if (fullToken) {
        currentToken = fullToken;
      }
      reportStatus(true, false, authMode, undefined, fullToken);

      heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        }
      }, 15000);
      return;
    }

    if (data.type === "pong") {
      return;
    }

    if (data.jsonrpc === "2.0" && data.id !== undefined && typeof data.method === "string") {
      const rpcReq = data as unknown as RpcRequest;
      chrome.runtime.sendMessage(
        {
          target: "background",
          type: "BRIDGE_RPC_REQUEST",
          request: rpcReq,
        },
        (resp?: { ok?: boolean; result?: unknown; code?: number; message?: string }) => {
          if (ws.readyState !== WebSocket.OPEN) {
            return;
          }
          if (chrome.runtime.lastError) {
            ws.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id: rpcReq.id,
                error: { code: -32603, message: chrome.runtime.lastError.message ?? "SW error" },
              })
            );
            return;
          }
          if (resp?.ok) {
            ws.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id: rpcReq.id,
                result: resp.result,
              })
            );
          } else {
            ws.send(
              JSON.stringify({
                jsonrpc: "2.0",
                id: rpcReq.id,
                error: {
                  code: resp?.code ?? -32000,
                  message: resp?.message ?? "Execution failed",
                },
              })
            );
          }
        }
      );
    }
  });

  ws.addEventListener("close", (ev) => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (socket === ws) {
      socket = null;
    }
    if (manualReconnect) {
      return;
    }
    const reason =
      ev.code === 4001
        ? "Optional token mismatch — open Advanced below or clear token"
        : !welcomed
          ? `Waiting for MCP server on 127.0.0.1:${currentPort}`
          : `Bridge disconnected (${ev.code}) — reconnecting`;
    reportStatus(false, false, currentToken ? "token" : "auto", reason);
    scheduleReconnect();
  });

  ws.addEventListener("error", () => {
    // close handler updates status and schedules reconnect
  });
}

function openKeepalivePort(): void {
  try {
    const port = chrome.runtime.connect({ name: "byswift-keepalive" });
    port.onDisconnect.addListener(() => {
      setTimeout(openKeepalivePort, 1000);
    });
  } catch {
    setTimeout(openKeepalivePort, 1000);
  }
}

openKeepalivePort();

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }
  const msg = message as Record<string, unknown>;
  if (msg.target !== "offscreen") {
    return false;
  }

  if (msg.type === "OFFSCREEN_CONNECT") {
    const nextPort = typeof msg.port === "number" ? msg.port : currentPort;
    const nextToken = typeof msg.token === "string" ? msg.token : currentToken;
    const force = Boolean(msg.force);
    if (typeof msg.extensionVersion === "string" && msg.extensionVersion) {
      currentExtensionVersion = msg.extensionVersion;
    }

    const sameTarget = nextPort === currentPort && nextToken === currentToken;
    if (!force && sameTarget && socket && socket.readyState === WebSocket.OPEN) {
      reportStatus(
        true,
        false,
        currentToken ? "token" : "auto",
        undefined,
        currentToken || undefined
      );
      sendResponse({ ok: true, reused: true });
      return false;
    }
    if (!force && sameTarget && socket && socket.readyState === WebSocket.CONNECTING) {
      sendResponse({ ok: true, connecting: true });
      return false;
    }

    currentPort = nextPort;
    currentToken = nextToken;
    connectWebSocket();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.runtime.sendMessage({ target: "background", type: "OFFSCREEN_READY" }, (cfg?: {
  port?: number;
  token?: string;
  extensionVersion?: string;
}) => {
  if (chrome.runtime.lastError || !cfg) {
    connectWebSocket();
    return;
  }
  if (typeof cfg.port === "number") {
    currentPort = cfg.port;
  }
  if (typeof cfg.token === "string") {
    currentToken = cfg.token;
  }
  if (typeof cfg.extensionVersion === "string" && cfg.extensionVersion) {
    currentExtensionVersion = cfg.extensionVersion;
  }
  connectWebSocket();
});
