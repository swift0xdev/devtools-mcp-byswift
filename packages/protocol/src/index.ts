import { z } from "zod";

export const BRAND_NAME = "bySwift";
export const PACKAGE_NAME = "devtools-mcp-byswift";
export const EXTENSION_DISPLAY_NAME = "DevTools MCP — bySwift";
export const DEFAULT_BRIDGE_HOST = "127.0.0.1";
export const DEFAULT_BRIDGE_PORT = 47923;
export const PROTOCOL_VERSION = "1.0.0";

// ============================================================================
// JSON-RPC 2.0 & Bridge Wire Protocol
// ============================================================================

export const RpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});
export type RpcError = z.infer<typeof RpcErrorSchema>;

export const RpcRequestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type RpcRequest = z.infer<typeof RpcRequestSchema>;

export const RpcResponseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]),
  result: z.unknown().optional(),
  error: RpcErrorSchema.optional(),
});
export type RpcResponse = z.infer<typeof RpcResponseSchema>;

export const AuthModeSchema = z.enum(["auto", "token"]);
export type AuthMode = z.infer<typeof AuthModeSchema>;

export const BridgeHelloSchema = z.object({
  type: z.literal("hello"),
  token: z.string().optional(),
  extensionId: z.string().optional(),
  extensionVersion: z.string().optional(),
  browserUserAgent: z.string().optional(),
});
export type BridgeHello = z.infer<typeof BridgeHelloSchema>;

export const BridgeWelcomeSchema = z.object({
  type: z.literal("welcome"),
  protocolVersion: z.string(),
  token: z.string().optional(),
  authMode: AuthModeSchema.default("auto"),
  brand: z.string(),
  package: z.string(),
});
export type BridgeWelcome = z.infer<typeof BridgeWelcomeSchema>;

export const BridgePingSchema = z.object({
  type: z.literal("ping"),
  ts: z.number(),
});
export type BridgePing = z.infer<typeof BridgePingSchema>;

export const BridgePongSchema = z.object({
  type: z.literal("pong"),
  ts: z.number(),
});
export type BridgePong = z.infer<typeof BridgePongSchema>;

// ============================================================================
// Shared Domain Types
// ============================================================================

export const PolicyModeSchema = z.enum(["standard", "strict"]);
export type PolicyMode = z.infer<typeof PolicyModeSchema>;

export const DomainFlagSchema = z.enum(["console", "network", "dom", "page", "debugger"]);
export type DomainFlag = z.infer<typeof DomainFlagSchema>;

export const TabInfoSchema = z.object({
  tabId: z.number().int(),
  windowId: z.number().int(),
  title: z.string(),
  url: z.string(),
  active: z.boolean(),
  attached: z.boolean(),
  protected: z.boolean(),
  domains: z.array(DomainFlagSchema).default([]),
});
export type TabInfo = z.infer<typeof TabInfoSchema>;

export const ConsoleLevelSchema = z.enum([
  "log",
  "info",
  "warn",
  "error",
  "debug",
  "trace",
  "dir",
  "table",
  "assert",
  "exception",
]);
export type ConsoleLevel = z.infer<typeof ConsoleLevelSchema>;

export const ConsoleEntrySchema = z.object({
  id: z.number().int(),
  timestamp: z.number(),
  level: ConsoleLevelSchema,
  source: z.enum(["console", "exception", "log"]),
  text: z.string(),
  url: z.string().optional(),
  lineNumber: z.number().int().optional(),
  columnNumber: z.number().int().optional(),
  stackTrace: z.string().optional(),
});
export type ConsoleEntry = z.infer<typeof ConsoleEntrySchema>;

export const NetworkEntrySummarySchema = z.object({
  requestId: z.string(),
  url: z.string(),
  method: z.string(),
  resourceType: z.string(),
  status: z.number().int().optional(),
  statusText: z.string().optional(),
  mimeType: z.string().optional(),
  failed: z.boolean(),
  failureText: z.string().optional(),
  startedAt: z.number(),
  durationMs: z.number().optional(),
  encodedDataLength: z.number().optional(),
  initiatorType: z.string().optional(),
});
export type NetworkEntrySummary = z.infer<typeof NetworkEntrySummarySchema>;

export const NetworkEntryDetailSchema = NetworkEntrySummarySchema.extend({
  requestHeaders: z.record(z.string(), z.string()),
  responseHeaders: z.record(z.string(), z.string()),
  postData: z.string().optional(),
  postDataTruncated: z.boolean().optional(),
  responseBody: z.string().optional(),
  responseBodyBase64: z.boolean().optional(),
  responseBodyTruncated: z.boolean().optional(),
  responseBodyOriginalLength: z.number().int().optional(),
  initiatorUrl: z.string().optional(),
  initiatorLineNumber: z.number().int().optional(),
  headersRedacted: z.boolean(),
});
export type NetworkEntryDetail = z.infer<typeof NetworkEntryDetailSchema>;

export const DomNodeMatchSchema = z.object({
  index: z.number().int(),
  nodeId: z.number().int(),
  tagName: z.string(),
  id: z.string().optional(),
  className: z.string().optional(),
  attributes: z.record(z.string(), z.string()),
  textPreview: z.string(),
  inShadowDom: z.boolean(),
  boundingBox: z
    .object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    })
    .optional(),
  outerHtml: z.string().optional(),
  outerHtmlTruncated: z.boolean().optional(),
});
export type DomNodeMatch = z.infer<typeof DomNodeMatchSchema>;

export const AuditEventSchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  method: z.string(),
  tabId: z.number().int().optional(),
  durationMs: z.number(),
  ok: z.boolean(),
  summary: z.string(),
  errorMessage: z.string().optional(),
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

export const UserScriptEngineModeSchema = z.enum(["userScripts", "scripting-fallback"]);
export type UserScriptEngineMode = z.infer<typeof UserScriptEngineModeSchema>;

export const UserScriptRunAtSchema = z.enum(["document_start", "document_end", "document_idle"]);
export type UserScriptRunAt = z.infer<typeof UserScriptRunAtSchema>;

export const UserScriptWorldSchema = z.enum(["MAIN", "USER_SCRIPT"]);
export type UserScriptWorld = z.infer<typeof UserScriptWorldSchema>;

export const UserScriptRevisionSchema = z.object({
  version: z.number().int(),
  updatedAt: z.number(),
  code: z.string(),
  css: z.string().optional(),
  removeSelectors: z.array(z.string()).optional(),
  unlockScroll: z.boolean().optional(),
});
export type UserScriptRevision = z.infer<typeof UserScriptRevisionSchema>;

export const UserScriptRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  matches: z.array(z.string()),
  excludes: z.array(z.string()).default([]),
  runAt: UserScriptRunAtSchema.default("document_start"),
  world: UserScriptWorldSchema.default("MAIN"),
  enabled: z.boolean().default(true),
  code: z.string().default(""),
  css: z.string().optional(),
  removeSelectors: z.array(z.string()).default([]),
  unlockScroll: z.boolean().default(false),
  version: z.number().int().default(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  runCount: z.number().int().default(0),
  lastRunAt: z.number().optional(),
  lastError: z.string().optional(),
  revisions: z.array(UserScriptRevisionSchema).default([]),
});
export type UserScriptRecord = z.infer<typeof UserScriptRecordSchema>;

export const UserScriptLogEntrySchema = z.object({
  id: z.number().int(),
  scriptId: z.string(),
  scriptName: z.string(),
  tabId: z.number().int().optional(),
  url: z.string().optional(),
  timestamp: z.number(),
  level: z.enum(["info", "error"]),
  message: z.string(),
});
export type UserScriptLogEntry = z.infer<typeof UserScriptLogEntrySchema>;

export const NetworkMockRuleSchema = z.object({
  id: z.string(),
  tabId: z.number().int(),
  urlPattern: z.string(),
  method: z.string().optional(),
  action: z.enum(["mock", "block", "modifyHeaders"]),
  status: z.number().int().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional(),
  enabled: z.boolean().default(true),
  hitCount: z.number().int().default(0),
});
export type NetworkMockRule = z.infer<typeof NetworkMockRuleSchema>;

export const ScriptSourceInfoSchema = z.object({
  scriptId: z.string(),
  url: z.string(),
  startLine: z.number().int(),
  endLine: z.number().int(),
  length: z.number().int().optional(),
  sourceMapUrl: z.string().optional(),
  isModule: z.boolean().optional(),
});
export type ScriptSourceInfo = z.infer<typeof ScriptSourceInfoSchema>;

export const WebSocketFrameEntrySchema = z.object({
  id: z.number().int(),
  requestId: z.string(),
  url: z.string(),
  direction: z.enum(["sent", "received"]),
  opcode: z.number().int(),
  payload: z.string(),
  truncated: z.boolean(),
  timestamp: z.number(),
});
export type WebSocketFrameEntry = z.infer<typeof WebSocketFrameEntrySchema>;

export const BreakpointInfoSchema = z.object({
  breakpointId: z.string(),
  type: z.enum(["line", "xhr"]),
  url: z.string().optional(),
  lineNumber: z.number().int().optional(),
  columnNumber: z.number().int().optional(),
  condition: z.string().optional(),
  urlSubstring: z.string().optional(),
});
export type BreakpointInfo = z.infer<typeof BreakpointInfoSchema>;

export const SecuritySeveritySchema = z.enum(["critical", "high", "medium", "low", "info"]);
export type SecuritySeverity = z.infer<typeof SecuritySeveritySchema>;

export const SecurityFindingSchema = z.object({
  severity: SecuritySeveritySchema,
  category: z.enum(["headers", "csp", "cors", "cookies", "secrets", "sourcemaps", "jwt"]),
  title: z.string(),
  detail: z.string(),
  evidence: z.string().optional(),
  remediation: z.string(),
});
export type SecurityFinding = z.infer<typeof SecurityFindingSchema>;

export const DecodedJwtSummarySchema = z.object({
  source: z.string(),
  header: z.record(z.string(), z.unknown()),
  payload: z.record(z.string(), z.unknown()),
  expired: z.boolean().optional(),
});
export type DecodedJwtSummary = z.infer<typeof DecodedJwtSummarySchema>;

export const SecurityAuditReportSchema = z.object({
  tabId: z.number().int(),
  url: z.string(),
  timestamp: z.number(),
  score: z.number().int().min(0).max(100),
  counts: z.object({
    critical: z.number().int(),
    high: z.number().int(),
    medium: z.number().int(),
    low: z.number().int(),
    info: z.number().int(),
  }),
  findings: z.array(SecurityFindingSchema),
  sourceMapsFound: z.array(z.string()),
  jwtsDecoded: z.array(DecodedJwtSummarySchema),
  cookiesAudited: z.number().int(),
  headersAudited: z.boolean(),
});
export type SecurityAuditReport = z.infer<typeof SecurityAuditReportSchema>;

export const ExtensionStateSnapshotSchema = z.object({
  connected: z.boolean(),
  connecting: z.boolean(),
  port: z.number().int(),
  authMode: AuthModeSchema.default("auto"),
  killSwitchActive: z.boolean(),
  policyMode: PolicyModeSchema,
  redactSecrets: z.boolean(),
  userScriptsAvailable: z.boolean(),
  userscriptEngine: UserScriptEngineModeSchema.default("scripting-fallback"),
  chromeVersion: z.number().int().nullable(),
  attachedTabIds: z.array(z.number().int()),
  tabs: z.array(TabInfoSchema),
  scripts: z.array(UserScriptRecordSchema).default([]),
  mockRulesCount: z.number().int().default(0),
  wsFramesCount: z.number().int().default(0),
  scriptsParsedCount: z.number().int().default(0),
  lastAuditReport: SecurityAuditReportSchema.optional(),
  auditLog: z.array(AuditEventSchema),
  lastError: z.string().optional(),
});
export type ExtensionStateSnapshot = z.infer<typeof ExtensionStateSnapshotSchema>;

// ============================================================================
// Phase 1 MCP Tool Input Schemas (12 Core Tools)
// ============================================================================

export const TabsListInputSchema = z.object({
  attachedOnly: z
    .boolean()
    .optional()
    .describe("Return only tabs currently attached via chrome.debugger."),
});

export const TabAttachInputSchema = z.object({
  tabId: z
    .number()
    .int()
    .optional()
    .describe("Existing Chrome tab ID to attach to. If omitted, provide url to open a new tab."),
  url: z
    .string()
    .url()
    .optional()
    .describe("Optional URL to open in a new tab and immediately attach."),
  enableDomains: z
    .array(DomainFlagSchema)
    .optional()
    .describe("CDP domains to enable immediately (default: ['console', 'network', 'dom', 'page'])."),
});

export const TabDetachInputSchema = z.object({
  tabId: z.number().int().describe("Tab ID to detach from."),
});

export const TabNavigateInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  url: z.string().optional().describe("Destination URL when action is 'goto'."),
  action: z
    .enum(["goto", "reload", "back", "forward"])
    .optional()
    .default("goto")
    .describe("Navigation action (default: 'goto')."),
  ignoreCache: z
    .boolean()
    .optional()
    .default(false)
    .describe("Bypass browser cache when action is 'reload'."),
  waitUntil: z
    .enum(["none", "load", "networkIdle"])
    .optional()
    .default("load")
    .describe("Lifecycle state to wait for after navigation."),
  timeoutMs: z
    .number()
    .int()
    .min(500)
    .max(60000)
    .optional()
    .default(15000)
    .describe("Max wait duration in milliseconds (default: 15000)."),
});

export const ConsoleReadInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  level: z
    .enum(["all", "log", "info", "warn", "error", "debug"])
    .optional()
    .default("all")
    .describe("Filter console entries by severity level."),
  search: z.string().optional().describe("Case-insensitive substring filter on message text or URL."),
  sinceId: z
    .number()
    .int()
    .optional()
    .describe("Return only entries with id strictly greater than sinceId."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .default(50)
    .describe("Max entries to return (default: 50)."),
});

export const ConsoleClearInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
});

export const RuntimeEvalInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  expression: z.string().min(1).describe("JavaScript expression to evaluate in the page MAIN world."),
  awaitPromise: z
    .boolean()
    .optional()
    .default(true)
    .describe("Await if the expression evaluates to a Promise."),
  returnByValue: z
    .boolean()
    .optional()
    .default(true)
    .describe("Serialize JSON-compatible result by value."),
  maxOutputChars: z
    .number()
    .int()
    .min(200)
    .max(100000)
    .optional()
    .default(12000)
    .describe("Max serialized characters returned to protect LLM context."),
});

export const NetworkListInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  urlRegex: z.string().optional().describe("Optional regex filter tested against request URL."),
  method: z.string().optional().describe("Optional HTTP method filter (GET, POST, etc.)."),
  statusMin: z.number().int().optional().describe("Minimum HTTP status code."),
  statusMax: z.number().int().optional().describe("Maximum HTTP status code."),
  resourceType: z
    .string()
    .optional()
    .describe("Optional CDP resourceType filter (XHR, Fetch, Document, Script, etc.)."),
  failedOnly: z.boolean().optional().default(false).describe("Return only failed or >=400 requests."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(250)
    .optional()
    .default(50)
    .describe("Max entries to return (default: 50)."),
});

export const NetworkDetailInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  requestId: z.string().min(1).describe("CDP requestId from network_list."),
  includeBody: z
    .boolean()
    .optional()
    .default(true)
    .describe("Fetch decoded response body via Network.getResponseBody."),
  maxBodyChars: z
    .number()
    .int()
    .min(200)
    .max(100000)
    .optional()
    .default(12000)
    .describe("Max response body characters returned (default: 12000)."),
});

export const DomQueryInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  selector: z.string().min(1).describe("CSS selector (pierces open Shadow DOM) or XPath expression."),
  mode: z.enum(["css", "xpath"]).optional().default("css").describe("Query mode (default: 'css')."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .default(20)
    .describe("Max matching nodes to return (default: 20)."),
  includeOuterHtml: z
    .boolean()
    .optional()
    .default(false)
    .describe("Include truncated outerHTML snippet for each matched node."),
  maxHtmlChars: z
    .number()
    .int()
    .min(100)
    .max(20000)
    .optional()
    .default(1500)
    .describe("Max outerHTML characters per node (default: 1500)."),
});

export const PageScreenshotInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  format: z.enum(["png", "jpeg", "webp"]).optional().default("png").describe("Image format."),
  quality: z
    .number()
    .int()
    .min(10)
    .max(100)
    .optional()
    .default(85)
    .describe("Compression quality (10-100) for jpeg/webp."),
  fullPage: z
    .boolean()
    .optional()
    .default(false)
    .describe("Capture entire scrollable page beyond viewport."),
  selector: z
    .string()
    .optional()
    .describe("Optional CSS selector to crop screenshot to a specific element."),
});

export const CdpRawInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  method: z.string().min(1).describe("Exact Chrome DevTools Protocol method (e.g. 'Performance.getMetrics')."),
  params: z.record(z.string(), z.unknown()).optional().describe("Optional CDP command parameters object."),
});

export const PHASE1_TOOL_SCHEMAS = {
  tabs_list: TabsListInputSchema,
  tab_attach: TabAttachInputSchema,
  tab_detach: TabDetachInputSchema,
  tab_navigate: TabNavigateInputSchema,
  console_read: ConsoleReadInputSchema,
  console_clear: ConsoleClearInputSchema,
  runtime_eval: RuntimeEvalInputSchema,
  network_list: NetworkListInputSchema,
  network_detail: NetworkDetailInputSchema,
  dom_query: DomQueryInputSchema,
  page_screenshot: PageScreenshotInputSchema,
  cdp_raw: CdpRawInputSchema,
} as const;

export type Phase1ToolName = keyof typeof PHASE1_TOOL_SCHEMAS;
export type TabsListInput = z.infer<typeof TabsListInputSchema>;
export type TabAttachInput = z.infer<typeof TabAttachInputSchema>;
export type TabDetachInput = z.infer<typeof TabDetachInputSchema>;
export type TabNavigateInput = z.infer<typeof TabNavigateInputSchema>;
export type ConsoleReadInput = z.infer<typeof ConsoleReadInputSchema>;
export type ConsoleClearInput = z.infer<typeof ConsoleClearInputSchema>;
export type RuntimeEvalInput = z.infer<typeof RuntimeEvalInputSchema>;
export type NetworkListInput = z.infer<typeof NetworkListInputSchema>;
export type NetworkDetailInput = z.infer<typeof NetworkDetailInputSchema>;
export type DomQueryInput = z.infer<typeof DomQueryInputSchema>;
export type PageScreenshotInput = z.infer<typeof PageScreenshotInputSchema>;
export type CdpRawInput = z.infer<typeof CdpRawInputSchema>;

// ============================================================================
// Phase 2 MCP Tool Input Schemas (Userscript Studio + Mocking + Interact + Storage)
// ============================================================================

export const UserscriptListInputSchema = z.object({
  enabledOnly: z.boolean().optional().describe("Return only enabled persistent userscripts."),
  matchUrl: z.string().optional().describe("Filter scripts whose @match/@exclude rules match this URL."),
});

export const UserscriptUpsertInputSchema = z.object({
  id: z.string().optional().describe("Existing script id to update (omit to create new or match by name)."),
  name: z.string().optional().describe("Human-readable script name (required unless rawTampermonkeySource sets @name)."),
  description: z.string().optional().describe("Short description of what this userscript does."),
  matches: z
    .array(z.string())
    .optional()
    .describe("URL match patterns like '*://shiid4u.here/*' or 'https://example.com/*'."),
  excludes: z.array(z.string()).optional().describe("URL exclude patterns."),
  runAt: UserScriptRunAtSchema.optional().default("document_start").describe("When to inject."),
  world: UserScriptWorldSchema.optional().default("MAIN").describe("Execution world: MAIN or USER_SCRIPT."),
  enabled: z.boolean().optional().default(true).describe("Whether the script is active."),
  code: z.string().optional().describe("JavaScript code to execute on matching pages."),
  css: z.string().optional().describe("CSP-immune CSS to inject on matching pages."),
  removeSelectors: z
    .array(z.string())
    .optional()
    .describe("CSS selectors to hide instantly + remove automatically via MutationObserver."),
  unlockScroll: z
    .boolean()
    .optional()
    .default(false)
    .describe("Force html/body overflow: auto !important to defeat scroll locks."),
  rawTampermonkeySource: z
    .string()
    .optional()
    .describe("Optional full ==UserScript== Tampermonkey script text to parse and store."),
  injectNow: z
    .boolean()
    .optional()
    .default(true)
    .describe("Immediately apply the saved script to all currently open matching tabs."),
});

export const UserscriptManageInputSchema = z.object({
  id: z.string().min(1).describe("Userscript id."),
  action: z
    .enum(["enable", "disable", "delete", "rollback", "run_now"])
    .describe("Management action to perform on the persistent userscript."),
});

export const UserscriptLogsInputSchema = z.object({
  scriptId: z.string().optional().describe("Optional script id filter."),
  limit: z.number().int().min(1).max(200).optional().default(50).describe("Max log entries to return."),
});

export const NetworkMockSetInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  id: z.string().optional().describe("Optional rule id to update."),
  urlPattern: z.string().min(1).describe("Wildcard URL pattern (e.g. '*://api.example.com/v1/*')."),
  method: z.string().optional().describe("Optional HTTP method filter (GET, POST, etc.)."),
  action: z
    .enum(["mock", "block", "modifyHeaders"])
    .describe("mock = fulfill custom response, block = fail request, modifyHeaders = override request headers."),
  status: z.number().int().min(100).max(599).optional().default(200).describe("HTTP status for action='mock'."),
  headers: z.record(z.string(), z.string()).optional().describe("Response headers (mock) or request headers (modifyHeaders)."),
  body: z.string().optional().describe("Response body string for action='mock'."),
  enabled: z.boolean().optional().default(true).describe("Whether rule is enabled."),
});

export const NetworkMockManageInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  action: z.enum(["list", "toggle", "delete", "clear"]).describe("Manage active Fetch mock/intercept rules."),
  id: z.string().optional().describe("Rule id for toggle or delete."),
  enabled: z.boolean().optional().describe("Explicit enabled flag when action='toggle'."),
});

export const PageInteractInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  action: z.enum(["click", "type", "key", "hover", "scroll"]).describe("Trusted CDP input interaction."),
  selector: z.string().optional().describe("Optional CSS selector to target/focus."),
  x: z.number().optional().describe("Optional viewport X coordinate."),
  y: z.number().optional().describe("Optional viewport Y coordinate."),
  text: z.string().optional().describe("Text to type when action='type'."),
  key: z.string().optional().describe("Key name (e.g. 'Enter', 'Escape', 'Tab') when action='key'."),
  deltaY: z.number().optional().default(400).describe("Scroll deltaY in pixels when action='scroll'."),
  clearFirst: z.boolean().optional().default(false).describe("Clear existing input value before typing."),
});

export const StorageManageInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  store: z.enum(["localStorage", "sessionStorage", "cookies"]).describe("Browser storage target."),
  action: z.enum(["list", "get", "set", "delete", "clear"]).describe("Storage operation."),
  key: z.string().optional().describe("Key or cookie name."),
  value: z.string().optional().describe("Value to write for action='set'."),
  url: z.string().optional().describe("Optional cookie URL override (defaults to tab URL)."),
});

export const SourcesListInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  urlRegex: z.string().optional().describe("Optional regex filter on script URL."),
  limit: z.number().int().min(1).max(500).optional().default(100).describe("Max scripts returned."),
});

export const SourcesSearchInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  query: z.string().min(1).describe("String or regex pattern to search across loaded JS bundles."),
  isRegex: z.boolean().optional().default(false).describe("Treat query as regular expression."),
  caseSensitive: z.boolean().optional().default(false).describe("Case-sensitive search."),
  urlRegex: z.string().optional().describe("Limit search to scripts whose URL matches this regex."),
  maxMatches: z.number().int().min(1).max(200).optional().default(40).describe("Max total line matches."),
});

export const SourcesReadInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  scriptId: z.string().min(1).describe("CDP scriptId from sources_list or sources_search."),
  startLine: z.number().int().min(1).optional().default(1).describe("1-based start line."),
  endLine: z.number().int().min(1).optional().describe("1-based end line."),
  maxChars: z.number().int().min(500).max(100000).optional().default(15000).describe("Max output characters."),
  prettyPrintMinified: z
    .boolean()
    .optional()
    .default(true)
    .describe("Auto-format single-line minified bundles before slicing lines."),
});

export const DebuggerBreakpointInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  action: z
    .enum(["set_line", "set_xhr", "remove", "list"])
    .describe("Set a line/conditional breakpoint, XHR URL breakpoint, remove one, or list active breakpoints."),
  url: z.string().optional().describe("Exact script URL for set_line."),
  urlRegex: z.string().optional().describe("URL regex for set_line (alternative to url)."),
  lineNumber: z.number().int().min(1).optional().describe("1-based line number for set_line."),
  columnNumber: z.number().int().min(0).optional().describe("Optional 0-based column number."),
  condition: z.string().optional().describe("Optional JS condition expression."),
  urlSubstring: z.string().optional().describe("URL substring for set_xhr."),
  breakpointId: z.string().optional().describe("Breakpoint ID for action='remove'."),
});

export const DebuggerControlInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  action: z
    .enum(["pause", "resume", "stepOver", "stepInto", "stepOut", "setPauseOnExceptions"])
    .describe("Debugger execution control action."),
  state: z
    .enum(["none", "uncaught", "all"])
    .optional()
    .describe("Exception pause state when action='setPauseOnExceptions'."),
});

export const DebuggerInspectFrameInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  callFrameIndex: z.number().int().min(0).optional().default(0).describe("0-based call frame index."),
  expression: z.string().optional().describe("Optional JS expression to evaluate inside the paused frame."),
  includeScopes: z.boolean().optional().default(true).describe("Include local/closure scope variables."),
});

export const WebSocketFramesInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  urlRegex: z.string().optional().describe("Optional regex filter on WebSocket URL."),
  direction: z.enum(["all", "sent", "received"]).optional().default("all").describe("Frame direction filter."),
  limit: z.number().int().min(1).max(200).optional().default(50).describe("Max frames to return."),
});

export const NetworkReplayInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  requestId: z.string().optional().describe("Existing requestId from network_list to replay."),
  url: z.string().optional().describe("Override or custom destination URL."),
  method: z.string().optional().describe("Override HTTP method."),
  headers: z.record(z.string(), z.string()).optional().describe("Optional headers to set/override."),
  body: z.string().optional().describe("Optional request body override."),
  credentials: z
    .enum(["include", "same-origin", "omit"])
    .optional()
    .default("include")
    .describe("Fetch credentials mode in the authenticated page context."),
  maxBodyChars: z.number().int().min(200).max(100000).optional().default(12000).describe("Max response chars."),
});

export const SecurityAuditInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  includeSecretsScan: z
    .boolean()
    .optional()
    .default(true)
    .describe("Passively scan loaded client JS/storage for masked credential patterns."),
  includeSourceMaps: z
    .boolean()
    .optional()
    .default(true)
    .describe("Check parsed JS scripts for exposed sourceMappingURL references."),
  includeJwtDecode: z
    .boolean()
    .optional()
    .default(true)
    .describe("Passively decode JWT headers/payloads found in storage/headers (read-only, signature stripped)."),
});

export const ApiSurfaceMapInputSchema = z.object({
  tabId: z.number().int().describe("Target attached tab ID."),
  scanLoadedScripts: z
    .boolean()
    .optional()
    .default(true)
    .describe("Extract referenced API/GraphQL/versioned paths from loaded JS bundles."),
  maxEndpoints: z.number().int().min(10).max(500).optional().default(150).describe("Max endpoints returned."),
});

export const DevtoolsBatchInputSchema = z.object({
  steps: z
    .array(
      z.object({
        method: z.string().min(1).describe("Any bySwift DevTools MCP tool name (excluding devtools_batch)."),
        params: z.record(z.string(), z.unknown()).optional().describe("Arguments object for that tool."),
      })
    )
    .min(1)
    .max(15)
    .describe("Sequential list of up to 15 DevTools calls executed in a single MCP turn."),
  stopOnError: z.boolean().optional().default(true).describe("Abort remaining steps if a step fails."),
});

export const ALL_TOOL_SCHEMAS = {
  ...PHASE1_TOOL_SCHEMAS,
  userscript_list: UserscriptListInputSchema,
  userscript_upsert: UserscriptUpsertInputSchema,
  userscript_manage: UserscriptManageInputSchema,
  userscript_logs: UserscriptLogsInputSchema,
  network_mock_set: NetworkMockSetInputSchema,
  network_mock_manage: NetworkMockManageInputSchema,
  page_interact: PageInteractInputSchema,
  storage_manage: StorageManageInputSchema,
  sources_list: SourcesListInputSchema,
  sources_search: SourcesSearchInputSchema,
  sources_read: SourcesReadInputSchema,
  debugger_breakpoint: DebuggerBreakpointInputSchema,
  debugger_control: DebuggerControlInputSchema,
  debugger_inspect_frame: DebuggerInspectFrameInputSchema,
  websocket_frames: WebSocketFramesInputSchema,
  network_replay: NetworkReplayInputSchema,
  security_audit: SecurityAuditInputSchema,
  api_surface_map: ApiSurfaceMapInputSchema,
  devtools_batch: DevtoolsBatchInputSchema,
} as const;

export type ToolName = keyof typeof ALL_TOOL_SCHEMAS;
export type UserscriptListInput = z.infer<typeof UserscriptListInputSchema>;
export type UserscriptUpsertInput = z.infer<typeof UserscriptUpsertInputSchema>;
export type UserscriptManageInput = z.infer<typeof UserscriptManageInputSchema>;
export type UserscriptLogsInput = z.infer<typeof UserscriptLogsInputSchema>;
export type NetworkMockSetInput = z.infer<typeof NetworkMockSetInputSchema>;
export type NetworkMockManageInput = z.infer<typeof NetworkMockManageInputSchema>;
export type PageInteractInput = z.infer<typeof PageInteractInputSchema>;
export type StorageManageInput = z.infer<typeof StorageManageInputSchema>;
export type SourcesListInput = z.infer<typeof SourcesListInputSchema>;
export type SourcesSearchInput = z.infer<typeof SourcesSearchInputSchema>;
export type SourcesReadInput = z.infer<typeof SourcesReadInputSchema>;
export type DebuggerBreakpointInput = z.infer<typeof DebuggerBreakpointInputSchema>;
export type DebuggerControlInput = z.infer<typeof DebuggerControlInputSchema>;
export type DebuggerInspectFrameInput = z.infer<typeof DebuggerInspectFrameInputSchema>;
export type WebSocketFramesInput = z.infer<typeof WebSocketFramesInputSchema>;
export type NetworkReplayInput = z.infer<typeof NetworkReplayInputSchema>;
export type SecurityAuditInput = z.infer<typeof SecurityAuditInputSchema>;
export type ApiSurfaceMapInput = z.infer<typeof ApiSurfaceMapInputSchema>;
export type DevtoolsBatchInput = z.infer<typeof DevtoolsBatchInputSchema>;
