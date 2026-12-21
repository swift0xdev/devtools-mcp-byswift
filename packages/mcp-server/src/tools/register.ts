import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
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
  type ToolName,
  type UserScriptRecord,
} from "@byswift/devtools-protocol";
import { BridgeRpcError, ExtensionBridge, ExtensionNotConnectedError } from "../bridge.js";
import { toErrorToolResult, toJsonToolResult } from "../formatters.js";
import { removeScriptFromDisk, syncScriptToDisk } from "../scripts-sync.js";

export type ExplicitToolAnnotations = Required<
  Pick<ToolAnnotations, "readOnlyHint" | "destructiveHint" | "idempotentHint" | "openWorldHint">
>;

export const TOOL_ANNOTATIONS: Record<ToolName, ExplicitToolAnnotations> = {
  // Phase 1 Core DevTools
  tabs_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  tab_attach: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  tab_detach: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  tab_navigate: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  console_read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  console_clear: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  runtime_eval: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  network_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  network_detail: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  dom_query: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  page_screenshot: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  cdp_raw: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  // Phase 2 Userscript Studio + Mocking + Interaction + Storage
  userscript_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userscript_upsert: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  userscript_manage: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  userscript_logs: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  network_mock_set: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  network_mock_manage: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  page_interact: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  storage_manage: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  // Phase 3 SecOps + JS Debugger + Replay + WebSockets + Batching
  sources_list: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  sources_search: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  sources_read: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  debugger_breakpoint: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  debugger_control: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  debugger_inspect_frame: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  websocket_frames: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  network_replay: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  security_audit: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  api_surface_map: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  devtools_batch: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
};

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

  server.registerTool(
    "tabs_list",
    {
      title: "List Browser Tabs",
      description:
        "List open browser tabs with tabId, URL, title, active state, and whether chrome.debugger is attached.",
      inputSchema: TabsListInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("tabs_list", args)
  );

  server.registerTool(
    "tab_attach",
    {
      title: "Attach DevTools to Tab",
      description:
        "Attach Chrome DevTools (chrome.debugger) to an existing tabId or open a new URL tab and attach immediately.",
      inputSchema: TabAttachInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => forward("tab_attach", args)
  );

  server.registerTool(
    "tab_detach",
    {
      title: "Detach DevTools from Tab",
      description:
        "Detach Chrome DevTools (chrome.debugger) from an attached tab and release its buffers.",
      inputSchema: TabDetachInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("tab_detach", args)
  );

  server.registerTool(
    "tab_navigate",
    {
      title: "Navigate Tab",
      description:
        "Navigate an attached tab (goto, reload, back, forward) and optionally wait for load or networkIdle.",
      inputSchema: TabNavigateInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("tab_navigate", args, (args.timeoutMs ?? 15000) + 5000)
  );

  server.registerTool(
    "console_read",
    {
      title: "Read Console Logs",
      description:
        "Read buffered console logs, warnings, errors, and uncaught exceptions from an attached tab.",
      inputSchema: ConsoleReadInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("console_read", args)
  );

  server.registerTool(
    "console_clear",
    {
      title: "Clear Console Buffer",
      description: "Clear the buffered console entries for an attached tab.",
      inputSchema: ConsoleClearInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("console_clear", args)
  );

  server.registerTool(
    "runtime_eval",
    {
      title: "Evaluate JavaScript",
      description:
        "Evaluate JavaScript in the page MAIN world of an attached tab (supports Promises and bounded serialization).",
      inputSchema: RuntimeEvalInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("runtime_eval", args)
  );

  server.registerTool(
    "network_list",
    {
      title: "List Network Requests",
      description:
        "List captured HTTP/XHR/Fetch/Document/Script requests from an attached tab with filters.",
      inputSchema: NetworkListInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("network_list", args)
  );

  server.registerTool(
    "network_detail",
    {
      title: "Inspect Network Request",
      description:
        "Inspect full request/response headers, POST payload, timing, initiator, and decoded response body for a requestId.",
      inputSchema: NetworkDetailInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("network_detail", args)
  );

  server.registerTool(
    "dom_query",
    {
      title: "Query DOM Elements",
      description:
        "Query DOM elements via CSS selector (pierces open Shadow DOM) or XPath, returning compact node metadata.",
      inputSchema: DomQueryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("dom_query", args)
  );

  server.registerTool(
    "page_screenshot",
    {
      title: "Capture Page Screenshot",
      description:
        "Capture a viewport, full-page, or element-cropped screenshot from an attached tab.",
      inputSchema: PageScreenshotInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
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

  server.registerTool(
    "cdp_raw",
    {
      title: "Send Raw CDP Command",
      description:
        "Send any raw Chrome DevTools Protocol (CDP) command directly to an attached tab for 100% F12 coverage.",
      inputSchema: CdpRawInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("cdp_raw", args)
  );

  // --- Phase 2: Permanent Userscript Studio + Live Mocking + Interaction + Storage (8 tools) ---

  server.registerTool(
    "userscript_list",
    {
      title: "List Permanent Userscripts",
      description:
        "List permanent Tampermonkey-style userscripts saved inside the extension (with @match patterns, enabled state, version, run count, and last error).",
      inputSchema: UserscriptListInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("userscript_list", args)
  );

  server.registerTool(
    "userscript_upsert",
    {
      title: "Create or Update Userscript",
      description:
        "Create or update a permanent Tampermonkey-style userscript (persists across all pages, tabs, and browser restarts even when detached or side panel closed; synced to ~/.byswift/devtools/scripts/).",
      inputSchema: UserscriptUpsertInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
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

  server.registerTool(
    "userscript_manage",
    {
      title: "Manage Userscript Lifecycle",
      description:
        "Enable, disable, delete, rollback to a previous revision, or immediately run a saved userscript on matching open tabs.",
      inputSchema: UserscriptManageInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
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

  server.registerTool(
    "userscript_logs",
    {
      title: "Read Userscript Logs",
      description:
        "Read execution logs and errors emitted by permanent userscripts across page navigations.",
      inputSchema: UserscriptLogsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("userscript_logs", args)
  );

  server.registerTool(
    "network_mock_set",
    {
      title: "Set Network Mock Rule",
      description:
        "Create or update a live CDP Fetch interception rule (mock response, block request, or modify request headers) on an attached tab.",
      inputSchema: NetworkMockSetInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("network_mock_set", args)
  );

  server.registerTool(
    "network_mock_manage",
    {
      title: "Manage Network Mock Rules",
      description:
        "List, toggle, delete, or clear active live network mock/interception rules on an attached tab.",
      inputSchema: NetworkMockManageInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => forward("network_mock_manage", args)
  );

  server.registerTool(
    "page_interact",
    {
      title: "Interact with Page",
      description:
        "Perform trusted CDP user input on an attached tab: click, type, key press, hover, or wheel scroll.",
      inputSchema: PageInteractInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("page_interact", args)
  );

  server.registerTool(
    "storage_manage",
    {
      title: "Manage Browser Storage",
      description:
        "Inspect, write, delete, or clear localStorage, sessionStorage, or cookies for an attached tab.",
      inputSchema: StorageManageInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => forward("storage_manage", args)
  );

  // --- Phase 3: SecOps Auditing + Full JS Debugger + Replay + WebSockets + Batching (11 tools) ---

  server.registerTool(
    "sources_list",
    {
      title: "List JS Sources",
      description:
        "List loaded JavaScript sources/bundles parsed on an attached tab (with scriptId, URL, and sourceMapURL).",
      inputSchema: SourcesListInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("sources_list", args)
  );

  server.registerTool(
    "sources_search",
    {
      title: "Search JS Sources",
      description:
        "Search across all loaded JavaScript sources in an attached tab for strings or regex patterns.",
      inputSchema: SourcesSearchInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("sources_search", args)
  );

  server.registerTool(
    "sources_read",
    {
      title: "Read JS Source Slice",
      description:
        "Read line slices of any loaded JavaScript source by scriptId (auto-beautifies single-line minified bundles).",
      inputSchema: SourcesReadInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("sources_read", args)
  );

  server.registerTool(
    "debugger_breakpoint",
    {
      title: "Manage JS Breakpoints",
      description:
        "Set/remove/list line, conditional, or XHR URL breakpoints in an attached tab.",
      inputSchema: DebuggerBreakpointInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("debugger_breakpoint", args)
  );

  server.registerTool(
    "debugger_control",
    {
      title: "Control JS Debugger",
      description:
        "Control JS debugger execution: pause, resume, stepOver, stepInto, stepOut, or setPauseOnExceptions.",
      inputSchema: DebuggerControlInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => forward("debugger_control", args)
  );

  server.registerTool(
    "debugger_inspect_frame",
    {
      title: "Inspect Paused Stack Frame",
      description:
        "Inspect call stack frames, local/closure scope variables, and evaluate expressions inside a paused stack frame.",
      inputSchema: DebuggerInspectFrameInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => forward("debugger_inspect_frame", args)
  );

  server.registerTool(
    "websocket_frames",
    {
      title: "Inspect WebSocket Frames",
      description:
        "Inspect captured WebSocket connections and recent sent/received frames on an attached tab.",
      inputSchema: WebSocketFramesInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("websocket_frames", args)
  );

  server.registerTool(
    "network_replay",
    {
      title: "Replay Authenticated Request",
      description:
        "Replay a captured HTTP request (or send a modified request) inside the page's authenticated context.",
      inputSchema: NetworkReplayInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("network_replay", args)
  );

  server.registerTool(
    "security_audit",
    {
      title: "Run Passive OWASP Audit",
      description:
        "Run a passive OWASP posture audit on an attached tab (headers, CSP, CORS, cookie flags, masked client secrets, source maps, and read-only JWT decoding).",
      inputSchema: SecurityAuditInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("security_audit", args, 45000)
  );

  server.registerTool(
    "api_surface_map",
    {
      title: "Map API Surface",
      description:
        "Catalog observed XHR/Fetch API endpoints plus API/GraphQL routes referenced in loaded JS bundles.",
      inputSchema: ApiSurfaceMapInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => forward("api_surface_map", args, 45000)
  );

  server.registerTool(
    "devtools_batch",
    {
      title: "Run DevTools Batch",
      description:
        "Execute up to 15 sequential DevTools MCP operations in a single turn to minimize LLM round-trip latency.",
      inputSchema: DevtoolsBatchInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => forward("devtools_batch", args, 60000)
  );
}
