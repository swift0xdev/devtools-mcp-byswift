import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebSocket } from "ws";
import { ALL_TOOL_SCHEMAS, UserscriptUpsertInputSchema } from "@byswift/devtools-protocol";
import { BridgeRpcError, ExtensionBridge } from "./bridge.js";
import { getPairingCode } from "./config.js";
import { redactHeaders, truncateString } from "./formatters.js";
import { formatTampermonkeyMirror, removeScriptFromDisk, syncScriptToDisk } from "./scripts-sync.js";
import { registerPhase1Tools, TOOL_ANNOTATIONS } from "./tools/register.js";

const TEST_TOKEN = "0123456789abcdef0123456789abcdef";

test("ExtensionBridge rejects non-extension origins (CSWSH protection)", async () => {
  const bridge = new ExtensionBridge({ host: "127.0.0.1", port: 0 });
  await bridge.start();

  try {
    const url = `ws://127.0.0.1:${bridge.getPort()}`;
    for (const origin of ["https://evil.example", "http://localhost:3000", "null"]) {
      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(url, { origin });
            ws.once("open", () => resolve());
            ws.once("error", (err) => reject(err));
          })
      );
    }
  } finally {
    await bridge.stop();
  }
});

test("ExtensionBridge zero-config mode auto-connects without token, serves /health, and routes RPC", async () => {
  const bridge = new ExtensionBridge({ host: "127.0.0.1", port: 0 });
  await bridge.start();
  const port = bridge.getPort();

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
    origin: "chrome-extension://testextensionid",
  });
  try {
    const welcome = await new Promise<Record<string, unknown>>((resolve, reject) => {
      ws.once("open", () => {
        ws.send(
          JSON.stringify({
            type: "hello",
            extensionId: "test-ext-id",
            extensionVersion: "0.1.0",
          })
        );
      });
      ws.once("message", (buf) => resolve(JSON.parse(buf.toString("utf8"))));
      ws.once("error", reject);
    });

    assert.equal(welcome.type, "welcome");
    assert.equal(welcome.brand, "bySwift");
    assert.equal(welcome.authMode, "auto");
    assert.equal(bridge.isConnected(), true);

    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.authMode, "auto");
    assert.equal(healthJson.extensionConnected, true);
    assert.equal("token" in healthJson, false);

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as {
        jsonrpc?: string;
        id?: number;
        method?: string;
      };
      if (msg.jsonrpc === "2.0" && msg.id !== undefined) {
        if (msg.method === "tabs_list") {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              result: { tabs: [{ tabId: 42, title: "Example", attached: false }] },
            })
          );
        } else if (msg.method === "runtime_eval") {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32000, message: "Tab not attached" },
            })
          );
        }
      }
    });

    const tabsResult = await bridge.call<{ tabs: Array<{ tabId: number }> }>("tabs_list", {});
    assert.equal(tabsResult.tabs[0]?.tabId, 42);

    await assert.rejects(
      () => bridge.call("runtime_eval", { tabId: 42, expression: "1+1" }),
      (err: unknown) => err instanceof BridgeRpcError && err.message === "Tab not attached"
    );
  } finally {
    ws.close();
    await bridge.stop();
  }
});

test("ExtensionBridge optional token mode rejects bad/missing token and accepts valid token", async () => {
  const bridge = new ExtensionBridge({ host: "127.0.0.1", port: 0, token: TEST_TOKEN });
  await bridge.start();
  const url = `ws://127.0.0.1:${bridge.getPort()}`;

  try {
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", token: "wrong-token" }));
      });
      ws.once("close", (code) => resolve(code));
      ws.once("error", reject);
    });
    assert.equal(closeCode, 4001);

    const wsGood = new WebSocket(url);
    const welcome = await new Promise<Record<string, unknown>>((resolve, reject) => {
      wsGood.once("open", () => {
        wsGood.send(JSON.stringify({ type: "hello", token: getPairingCode(TEST_TOKEN) }));
      });
      wsGood.once("message", (buf) => resolve(JSON.parse(buf.toString("utf8"))));
      wsGood.once("error", reject);
    });
    assert.equal(welcome.type, "welcome");
    assert.equal(welcome.authMode, "token");
    wsGood.close();
  } finally {
    await bridge.stop();
  }
});

test("redactHeaders and truncateString enforce security and token budgets", () => {
  const redacted = redactHeaders(
    {
      Authorization: "Bearer super-secret-jwt",
      Cookie: "session=abc123",
      "Content-Type": "application/json",
    },
    true
  );
  assert.equal(redacted.Authorization, "[REDACTED by bySwift policy]");
  assert.equal(redacted.Cookie, "[REDACTED by bySwift policy]");
  assert.equal(redacted["Content-Type"], "application/json");

  const trunc = truncateString("abcdefghij", 4);
  assert.equal(trunc.truncated, true);
  assert.equal(trunc.originalLength, 10);
  assert.ok(trunc.value.startsWith("abcd"));
});

test("scripts-sync formats Tampermonkey .user.js mirrors and syncs/removes on disk", () => {
  const parsed = UserscriptUpsertInputSchema.parse({
    name: "Test Shield",
    matches: ["*://shiid4u.here/*"],
    removeSelectors: [".ignielAdBlock"],
    unlockScroll: true,
    code: "console.log('ok');",
  });
  assert.equal(parsed.runAt, "document_start");
  assert.equal(parsed.injectNow, true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "byswift-scripts-test-"));
  try {
    const record = {
      id: "test-shield",
      name: "Test Shield",
      matches: ["*://shiid4u.here/*"],
      excludes: [],
      runAt: "document_start" as const,
      world: "MAIN" as const,
      enabled: true,
      code: "console.log('ok');",
      removeSelectors: [".ignielAdBlock"],
      unlockScroll: true,
      version: 2,
      createdAt: 1000,
      updatedAt: 2000,
      runCount: 1,
      revisions: [],
    };
    const formatted = formatTampermonkeyMirror(record);
    assert.ok(formatted.includes("// ==UserScript=="));
    assert.ok(formatted.includes("// @match        *://shiid4u.here/*"));
    assert.ok(formatted.includes(".ignielAdBlock"));

    const writtenPath = syncScriptToDisk(record, tmpDir);
    assert.equal(fs.existsSync(writtenPath), true);
    assert.equal(removeScriptFromDisk("test-shield", tmpDir), true);
    assert.equal(fs.existsSync(writtenPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ALL_TOOL_SCHEMAS exposes all 31 Phase 1-3 tools and validates SecOps inputs", () => {
  const names = Object.keys(ALL_TOOL_SCHEMAS);
  assert.equal(names.length, 31);

  const audit = ALL_TOOL_SCHEMAS.security_audit.parse({ tabId: 1 });
  assert.equal(audit.includeSecretsScan, true);
  assert.equal(audit.includeSourceMaps, true);
  assert.equal(audit.includeJwtDecode, true);

  const apiMap = ALL_TOOL_SCHEMAS.api_surface_map.parse({ tabId: 1 });
  assert.equal(apiMap.scanLoadedScripts, true);
  assert.equal(apiMap.maxEndpoints, 150);

  const bp = ALL_TOOL_SCHEMAS.debugger_breakpoint.parse({
    tabId: 1,
    action: "set_line",
    url: "https://example.com/app.js",
    lineNumber: 12,
  });
  assert.equal(bp.action, "set_line");

  const replay = ALL_TOOL_SCHEMAS.network_replay.parse({ tabId: 1, requestId: "100.1" });
  assert.equal(replay.credentials, "include");

  const batch = ALL_TOOL_SCHEMAS.devtools_batch.parse({
    steps: [{ method: "tabs_list", params: {} }],
  });
  assert.equal(batch.stopOnError, true);
});

test("ExtensionBridge shares live bridge via /rpc proxy when port is already bound", async () => {
  const primary = new ExtensionBridge({ host: "127.0.0.1", port: 0 });
  await primary.start();
  const port = primary.getPort();
  const secondary = new ExtensionBridge({ host: "127.0.0.1", port });

  const ws = new WebSocket(`ws://127.0.0.1:${port}`, {
    origin: "chrome-extension://testextensionid",
  });

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "hello", extensionId: "proxy-ext", extensionVersion: "0.3.0" }));
      });
      ws.once("message", () => resolve());
      ws.once("error", reject);
    });

    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf8")) as {
        jsonrpc?: string;
        id?: number;
        method?: string;
      };
      if (msg.jsonrpc === "2.0" && msg.id !== undefined && msg.method === "tabs_list") {
        ws.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id: msg.id,
            result: { tabs: [{ tabId: 77, title: "Shared Tab", attached: true }] },
          })
        );
      }
    });

    await secondary.start();
    const res = await secondary.call<{ tabs: Array<{ tabId: number; title: string }> }>("tabs_list", {});
    assert.equal(res.tabs[0]?.tabId, 77);
    assert.equal(res.tabs[0]?.title, "Shared Tab");

    const evilRes = await fetch(`http://127.0.0.1:${port}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.test",
      },
      body: JSON.stringify({ method: "tabs_list", params: {} }),
    });
    assert.equal(evilRes.status, 403);
  } finally {
    ws.close();
    await secondary.stop();
    await primary.stop();
  }
});

test("all 31 MCP tools validate schemas, register with McpServer, and expose explicit 4-hint annotations", () => {
  const sampleInputs = {
    tabs_list: ALL_TOOL_SCHEMAS.tabs_list.parse({ attachedOnly: false }),
    tab_attach: ALL_TOOL_SCHEMAS.tab_attach.parse({ tabId: 1 }),
    tab_detach: ALL_TOOL_SCHEMAS.tab_detach.parse({ tabId: 1 }),
    tab_navigate: ALL_TOOL_SCHEMAS.tab_navigate.parse({ tabId: 1, url: "https://example.com" }),
    console_read: ALL_TOOL_SCHEMAS.console_read.parse({ tabId: 1, level: "error" }),
    console_clear: ALL_TOOL_SCHEMAS.console_clear.parse({ tabId: 1 }),
    runtime_eval: ALL_TOOL_SCHEMAS.runtime_eval.parse({ tabId: 1, expression: "document.title" }),
    network_list: ALL_TOOL_SCHEMAS.network_list.parse({ tabId: 1, failedOnly: true }),
    network_detail: ALL_TOOL_SCHEMAS.network_detail.parse({ tabId: 1, requestId: "1.1" }),
    dom_query: ALL_TOOL_SCHEMAS.dom_query.parse({ tabId: 1, selector: "body" }),
    page_screenshot: ALL_TOOL_SCHEMAS.page_screenshot.parse({ tabId: 1, format: "png" }),
    cdp_raw: ALL_TOOL_SCHEMAS.cdp_raw.parse({ tabId: 1, method: "Runtime.evaluate" }),
    userscript_list: ALL_TOOL_SCHEMAS.userscript_list.parse({ enabledOnly: true }),
    userscript_upsert: ALL_TOOL_SCHEMAS.userscript_upsert.parse({
      name: "Sample",
      matches: ["https://example.com/*"],
      code: "console.log('hi');",
    }),
    userscript_manage: ALL_TOOL_SCHEMAS.userscript_manage.parse({ id: "sample", action: "enable" }),
    userscript_logs: ALL_TOOL_SCHEMAS.userscript_logs.parse({ limit: 10 }),
    network_mock_set: ALL_TOOL_SCHEMAS.network_mock_set.parse({
      tabId: 1,
      urlPattern: "*://api.example.com/*",
      action: "mock",
      body: "{}",
    }),
    network_mock_manage: ALL_TOOL_SCHEMAS.network_mock_manage.parse({ tabId: 1, action: "list" }),
    page_interact: ALL_TOOL_SCHEMAS.page_interact.parse({ tabId: 1, action: "click", selector: "button" }),
    storage_manage: ALL_TOOL_SCHEMAS.storage_manage.parse({
      tabId: 1,
      store: "localStorage",
      action: "list",
    }),
    sources_list: ALL_TOOL_SCHEMAS.sources_list.parse({ tabId: 1 }),
    sources_search: ALL_TOOL_SCHEMAS.sources_search.parse({ tabId: 1, query: "api" }),
    sources_read: ALL_TOOL_SCHEMAS.sources_read.parse({ tabId: 1, scriptId: "10" }),
    debugger_breakpoint: ALL_TOOL_SCHEMAS.debugger_breakpoint.parse({ tabId: 1, action: "list" }),
    debugger_control: ALL_TOOL_SCHEMAS.debugger_control.parse({ tabId: 1, action: "resume" }),
    debugger_inspect_frame: ALL_TOOL_SCHEMAS.debugger_inspect_frame.parse({ tabId: 1 }),
    websocket_frames: ALL_TOOL_SCHEMAS.websocket_frames.parse({ tabId: 1 }),
    network_replay: ALL_TOOL_SCHEMAS.network_replay.parse({ tabId: 1, requestId: "2.1" }),
    security_audit: ALL_TOOL_SCHEMAS.security_audit.parse({ tabId: 1 }),
    api_surface_map: ALL_TOOL_SCHEMAS.api_surface_map.parse({ tabId: 1 }),
    devtools_batch: ALL_TOOL_SCHEMAS.devtools_batch.parse({
      steps: [{ method: "tabs_list", params: {} }],
    }),
  };

  assert.equal(Object.keys(sampleInputs).length, 31);

  const server = new McpServer({ name: "devtools-mcp-byswift-test", version: "0.3.0" });
  const bridge = new ExtensionBridge({ host: "127.0.0.1", port: 0 });
  registerPhase1Tools(server, bridge);

  const allToolNames = Object.keys(ALL_TOOL_SCHEMAS) as Array<keyof typeof ALL_TOOL_SCHEMAS>;
  assert.equal(Object.keys(TOOL_ANNOTATIONS).length, 31);
  for (const name of allToolNames) {
    assert.ok(name in sampleInputs, `Missing test coverage for ${name}`);
    const hints = TOOL_ANNOTATIONS[name];
    assert.equal(typeof hints.readOnlyHint, "boolean", `${name}.readOnlyHint must be boolean`);
    assert.equal(typeof hints.destructiveHint, "boolean", `${name}.destructiveHint must be boolean`);
    assert.equal(typeof hints.idempotentHint, "boolean", `${name}.idempotentHint must be boolean`);
    assert.equal(typeof hints.openWorldHint, "boolean", `${name}.openWorldHint must be boolean`);
  }
});
