import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ApiSurfaceMapInputSchema,
  CdpRawInputSchema,
  ConsoleClearInputSchema,
  ConsoleReadInputSchema,
  DebuggerBreakpointInputSchema,
  DebuggerControlInputSchema,
  DebuggerInspectFrameInputSchema,
  DevtoolsBatchInputSchema,
  DomQueryInputSchema,
  NetworkDetailInputSchema,
  NetworkListInputSchema,
  NetworkMockManageInputSchema,
  NetworkMockSetInputSchema,
  NetworkReplayInputSchema,
  PageInteractInputSchema,
  PageScreenshotInputSchema,
  RuntimeEvalInputSchema,
  SecurityAuditInputSchema,
  SourcesListInputSchema,
  SourcesReadInputSchema,
  SourcesSearchInputSchema,
  StorageManageInputSchema,
  TabAttachInputSchema,
  TabDetachInputSchema,
  TabNavigateInputSchema,
  TabsListInputSchema,
  UserscriptListInputSchema,
  UserscriptLogsInputSchema,
  UserscriptManageInputSchema,
  UserscriptUpsertInputSchema,
  WebSocketFramesInputSchema,
  type UserScriptRecord,
} from "@byswift/devtools-protocol";
import { BridgeRpcError, ExtensionBridge, ExtensionNotConnectedError } from "../bridge.js";
import { toErrorToolResult, toJsonToolResult } from "../formatters.js";
import { removeScriptFromDisk, syncScriptToDisk } from "../scripts-sync.js";

interface ScreenshotRpcResult {
  tabId: number;
  format: "png" | "jpeg" | "webp";
  mimeType: string;
  dataBase64: string;
  width?: number;
  height?: number;
  fullPage: boolean;
  selector?: string;
}

export function registerPhase1Tools(server: McpServer, bridge: ExtensionBridge): void {
  const forward = async (method: string, params: Record<string, unknown>, timeoutMs = 30000) => {
    try {
      const result = await bridge.call(method, params, timeoutMs);
      return toJsonToolResult(result);
    } catch (err) {
      if (err instanceof ExtensionNotConnectedError) {
        return toErrorToolResult(
          err.message,
          "Make sure 'DevTools MCP — bySwift' is loaded and enabled in Brave/Chrome/Edge (click Reload in extensions page). It auto-connects to 127.0.0.1:47923 with zero setup."
        );
      }
      if (err instanceof BridgeRpcError) {
        return toErrorToolResult(`[${method}] ${err.message}`);
      }
      return toErrorToolResult(err instanceof Error ? err.message : String(err));
    }
  };

  // --- Phase 1 Core DevTools (12 tools) ---

  server.tool(
    "tabs_list",
    "List open browser tabs with tabId, URL, title, active state, and whether chrome.debugger is attached.",
    TabsListInputSchema.shape,
    async (args) => forward("tabs_list", args)
  );

  server.tool(
    "tab_attach",
    "Attach Chrome DevTools (chrome.debugger) to an existing tabId or open a new URL tab and attach immediately.",
    TabAttachInputSchema.shape,
    async (args) => forward("tab_attach", args)
  );

  server.tool(
    "tab_detach",
    "Detach Chrome DevTools (chrome.debugger) from an attached tab and release its buffers.",
    TabDetachInputSchema.shape,
    async (args) => forward("tab_detach", args)
  );

  server.tool(
    "tab_navigate",
    "Navigate an attached tab (goto, reload, back, forward) and optionally wait for load or networkIdle.",
    TabNavigateInputSchema.shape,
    async (args) => forward("tab_navigate", args, (args.timeoutMs ?? 15000) + 5000)
  );

  server.tool(
    "console_read",
    "Read buffered console logs, warnings, errors, and uncaught exceptions from an attached tab.",
    ConsoleReadInputSchema.shape,
    async (args) => forward("console_read", args)
  );

  server.tool(
    "console_clear",
    "Clear the buffered console entries for an attached tab.",
    ConsoleClearInputSchema.shape,
    async (args) => forward("console_clear", args)
  );

  server.tool(
    "runtime_eval",
    "Evaluate JavaScript in the page MAIN world of an attached tab (supports Promises and bounded serialization).",
    RuntimeEvalInputSchema.shape,
    async (args) => forward("runtime_eval", args)
  );

  server.tool(
    "network_list",
    "List captured HTTP/XHR/Fetch/Document/Script requests from an attached tab with filters.",
    NetworkListInputSchema.shape,
    async (args) => forward("network_list", args)
  );

  server.tool(
    "network_detail",
    "Inspect full request/response headers, POST payload, timing, initiator, and decoded response body for a requestId.",
    NetworkDetailInputSchema.shape,
    async (args) => forward("network_detail", args)
  );

  server.tool(
    "dom_query",
    "Query DOM elements via CSS selector (pierces open Shadow DOM) or XPath, returning compact node metadata.",
    DomQueryInputSchema.shape,
    async (args) => forward("dom_query", args)
  );

  server.tool(
    "page_screenshot",
    "Capture a viewport, full-page, or element-cropped screenshot from an attached tab.",
    PageScreenshotInputSchema.shape,
    async (args) => {
      try {
        const shot = await bridge.call<ScreenshotRpcResult>("page_screenshot", args, 30000);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  tabId: shot.tabId,
                  format: shot.format,
                  fullPage: shot.fullPage,
                  selector: shot.selector ?? null,
                  width: shot.width ?? null,
                  height: shot.height ?? null,
                  bytes: Math.floor((shot.dataBase64.length * 3) / 4),
                },
                null,
                2
              ),
            },
            {
              type: "image" as const,
              data: shot.dataBase64,
              mimeType: shot.mimeType,
            },
          ],
        };
      } catch (err) {
        if (err instanceof ExtensionNotConnectedError) {
          return toErrorToolResult(
            err.message,
            "Make sure 'DevTools MCP — bySwift' is loaded and enabled in Brave/Chrome/Edge (auto-connects on 127.0.0.1:47923)."
          );
        }
        return toErrorToolResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "cdp_raw",
    "Send any raw Chrome DevTools Protocol (CDP) command directly to an attached tab for 100% F12 coverage.",
    CdpRawInputSchema.shape,
    async (args) => forward("cdp_raw", args)
  );

  // --- Phase 2: Permanent Userscript Studio + Live Mocking + Interaction + Storage (8 tools) ---

  server.tool(
    "userscript_list",
    "List permanent Tampermonkey-style userscripts saved inside the extension (with @match patterns, enabled state, version, run count, and last error).",
    UserscriptListInputSchema.shape,
    async (args) => forward("userscript_list", args)
  );

  server.tool(
    "userscript_upsert",
    "Create or update a permanent Tampermonkey-style userscript (persists across all pages, tabs, and browser restarts even when detached or side panel closed; synced to ~/.byswift/devtools/scripts/).",
    UserscriptUpsertInputSchema.shape,
    async (args) => {
      try {
        const res = await bridge.call<{
          script: UserScriptRecord;
          appliedTabs: number;
          engine: string;
        }>("userscript_upsert", args, 30000);
        let mirrorPath: string | undefined;
        try {
          mirrorPath = syncScriptToDisk(res.script);
        } catch {
          // Non-fatal if local mirror write fails
        }
        return toJsonToolResult({ ...res, mirrorPath });
      } catch (err) {
        if (err instanceof ExtensionNotConnectedError) {
          return toErrorToolResult(err.message);
        }
        return toErrorToolResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "userscript_manage",
    "Enable, disable, delete, rollback to a previous revision, or immediately run a saved userscript on matching open tabs.",
    UserscriptManageInputSchema.shape,
    async (args) => {
      try {
        const res = await bridge.call<{
          ok: boolean;
          script?: UserScriptRecord;
          deleted?: boolean;
          appliedTabs?: number;
        }>("userscript_manage", args, 30000);
        try {
          if (args.action === "delete") {
            removeScriptFromDisk(args.id);
          } else if (res.script) {
            syncScriptToDisk(res.script);
          }
        } catch {
          // Non-fatal
        }
        return toJsonToolResult(res);
      } catch (err) {
        if (err instanceof ExtensionNotConnectedError) {
          return toErrorToolResult(err.message);
        }
        return toErrorToolResult(err instanceof Error ? err.message : String(err));
      }
    }
  );

  server.tool(
    "userscript_logs",
    "Read execution logs and errors emitted by permanent userscripts across page navigations.",
    UserscriptLogsInputSchema.shape,
    async (args) => forward("userscript_logs", args)
  );

  server.tool(
    "network_mock_set",
    "Create or update a live CDP Fetch interception rule (mock response, block request, or modify request headers) on an attached tab.",
    NetworkMockSetInputSchema.shape,
    async (args) => forward("network_mock_set", args)
  );

  server.tool(
    "network_mock_manage",
    "List, toggle, delete, or clear active live network mock/interception rules on an attached tab.",
    NetworkMockManageInputSchema.shape,
    async (args) => forward("network_mock_manage", args)
  );

  server.tool(
    "page_interact",
    "Perform trusted CDP user input on an attached tab: click, type, key press, hover, or wheel scroll.",
    PageInteractInputSchema.shape,
    async (args) => forward("page_interact", args)
  );

  server.tool(
    "storage_manage",
    "Inspect, write, delete, or clear localStorage, sessionStorage, or cookies for an attached tab.",
    StorageManageInputSchema.shape,
    async (args) => forward("storage_manage", args)
  );

  // --- Phase 3: SecOps Auditing + Full JS Debugger + Replay + WebSockets + Batching (11 tools) ---

  server.tool(
    "sources_list",
    "List loaded JavaScript sources/bundles parsed on an attached tab (with scriptId, URL, and sourceMapURL).",
    SourcesListInputSchema.shape,
    async (args) => forward("sources_list", args)
  );

  server.tool(
    "sources_search",
    "Search across all loaded JavaScript sources in an attached tab for strings or regex patterns.",
    SourcesSearchInputSchema.shape,
    async (args) => forward("sources_search", args)
  );

  server.tool(
    "sources_read",
    "Read line slices of any loaded JavaScript source by scriptId (auto-beautifies single-line minified bundles).",
    SourcesReadInputSchema.shape,
    async (args) => forward("sources_read", args)
  );

  server.tool(
    "debugger_breakpoint",
    "Set/remove/list line, conditional, or XHR URL breakpoints in an attached tab.",
    DebuggerBreakpointInputSchema.shape,
    async (args) => forward("debugger_breakpoint", args)
  );

  server.tool(
    "debugger_control",
    "Control JS debugger execution: pause, resume, stepOver, stepInto, stepOut, or setPauseOnExceptions.",
    DebuggerControlInputSchema.shape,
    async (args) => forward("debugger_control", args)
  );

  server.tool(
    "debugger_inspect_frame",
    "Inspect call stack frames, local/closure scope variables, and evaluate expressions inside a paused stack frame.",
    DebuggerInspectFrameInputSchema.shape,
    async (args) => forward("debugger_inspect_frame", args)
  );

  server.tool(
    "websocket_frames",
    "Inspect captured WebSocket connections and recent sent/received frames on an attached tab.",
    WebSocketFramesInputSchema.shape,
    async (args) => forward("websocket_frames", args)
  );

  server.tool(
    "network_replay",
    "Replay a captured HTTP request (or send a modified request) inside the page's authenticated context.",
    NetworkReplayInputSchema.shape,
    async (args) => forward("network_replay", args)
  );

  server.tool(
    "security_audit",
    "Run a passive OWASP posture audit on an attached tab (headers, CSP, CORS, cookie flags, masked client secrets, source maps, and read-only JWT decoding).",
    SecurityAuditInputSchema.shape,
    async (args) => forward("security_audit", args, 45000)
  );

  server.tool(
    "api_surface_map",
    "Catalog observed XHR/Fetch API endpoints plus API/GraphQL routes referenced in loaded JS bundles.",
    ApiSurfaceMapInputSchema.shape,
    async (args) => forward("api_surface_map", args, 45000)
  );

  server.tool(
    "devtools_batch",
    "Execute up to 15 sequential DevTools MCP operations in a single turn to minimize LLM round-trip latency.",
    DevtoolsBatchInputSchema.shape,
    async (args) => forward("devtools_batch", args, 60000)
  );
}
