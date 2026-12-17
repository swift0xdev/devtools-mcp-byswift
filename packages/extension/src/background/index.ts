import {
  DEFAULT_BRIDGE_PORT,
  type AuditEvent,
  type AuthMode,
  type ExtensionStateSnapshot,
  type PolicyMode,
  type RpcRequest,
  type SecurityAuditReport,
  type UserScriptRunAt,
  type UserScriptWorld,
} from "@byswift/devtools-protocol";
import { serializeTampermonkey } from "../userscripts/parser.js";
import { UserscriptManager } from "../userscripts/manager.js";
import { CdpManager } from "./cdp-manager.js";
import { detectChromeMajorVersion, isUserScriptsAvailable } from "./policy.js";
import { RingBuffer } from "./ring-buffer.js";

interface StoredExtensionConfig {
  port: number;
  token: string;
  policyMode: PolicyMode;
  redactSecrets: boolean;
}

const STORAGE_KEY = "byswift_devtools_config";
const OFFSCREEN_URL = "offscreen.html";
const KEEPALIVE_ALARM = "byswift_keepalive";

let config: StoredExtensionConfig = {
  port: DEFAULT_BRIDGE_PORT,
  token: "",
  policyMode: "standard",
  redactSecrets: true,
};

let wsConnected = false;
let wsConnecting = false;
let authMode: AuthMode = "auto";
let lastError: string | undefined;
let killSwitchActive = false;
let lastAuditReport: SecurityAuditReport | undefined;

const auditBuffer = new RingBuffer<AuditEvent>(120);
let auditSeq = 1;

const cdpManager = new CdpManager(() => {
  void broadcastStateToPanel();
});

const userscriptManager = new UserscriptManager(() => {
  void broadcastStateToPanel();
});

async function loadConfig(): Promise<void> {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const saved = data[STORAGE_KEY] as Partial<StoredExtensionConfig> | undefined;
  if (saved) {
    config = {
      port: typeof saved.port === "number" ? saved.port : DEFAULT_BRIDGE_PORT,
      token: typeof saved.token === "string" ? saved.token : "",
      policyMode: saved.policyMode === "strict" ? "strict" : "standard",
      redactSecrets: typeof saved.redactSecrets === "boolean" ? saved.redactSecrets : true,
    };
  }
  cdpManager.setPolicy({
    policyMode: config.policyMode,
    redactSecrets: config.redactSecrets,
  });
}

async function saveConfig(partial: Partial<StoredExtensionConfig>): Promise<void> {
  config = { ...config, ...partial };
  cdpManager.setPolicy({
    policyMode: config.policyMode,
    redactSecrets: config.redactSecrets,
  });
  await chrome.storage.local.set({ [STORAGE_KEY]: config });
}

async function ensureOffscreenDocument(): Promise<void> {
  const offscreenApi = chrome.offscreen as unknown as {
    hasDocument?: () => Promise<boolean>;
    createDocument: (opts: {
      url: string;
      reasons: string[];
      justification: string;
    }) => Promise<void>;
  };

  if (typeof offscreenApi.hasDocument === "function") {
    const exists = await offscreenApi.hasDocument().catch(() => false);
    if (exists) {
      return;
    }
  }

  try {
    await offscreenApi.createDocument({
      url: OFFSCREEN_URL,
      reasons: ["WORKERS"],
      justification: "Maintain persistent localhost WebSocket link to devtools-mcp-byswift.",
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("single offscreen document")) {
      try {
        await offscreenApi.createDocument({
          url: OFFSCREEN_URL,
          reasons: ["BLOBS"],
          justification: "Maintain persistent localhost WebSocket link to devtools-mcp-byswift.",
        });
      } catch {
        // Ignore if already created concurrently
      }
    }
  }
}

async function pushConnectToOffscreen(force = false): Promise<void> {
  await ensureOffscreenDocument();
  await chrome.runtime
    .sendMessage({
      target: "offscreen",
      type: "OFFSCREEN_CONNECT",
      port: config.port,
      token: config.token,
      extensionVersion: chrome.runtime.getManifest().version,
      force,
    })
    .catch(() => undefined);
}

async function buildStateSnapshot(): Promise<ExtensionStateSnapshot> {
  await userscriptManager.init();
  const { tabs } = await cdpManager.listTabs(false).catch(() => ({ tabs: [] }));
  const rawTabs = await chrome.tabs.query({});
  const attachedSet = new Set(cdpManager.getAttachedTabIds());
  const tabMap = new Map(tabs.map((t) => [t.tabId, t]));

  const operatorTabs = rawTabs
    .filter((t): t is chrome.tabs.Tab & { id: number } => typeof t.id === "number")
    .map((t) => {
      const existing = tabMap.get(t.id);
      if (existing) {
        return existing;
      }
      const url = t.url ?? "";
      return {
        tabId: t.id,
        windowId: t.windowId,
        title: t.title ?? "",
        url,
        active: Boolean(t.active),
        attached: attachedSet.has(t.id),
        protected:
          url.startsWith("chrome://") ||
          url.startsWith("brave://") ||
          url.startsWith("edge://") ||
          url.startsWith("chrome-extension://") ||
          url.startsWith("about:"),
        domains: [],
      };
    });

  const telemetry = cdpManager.getAggregateTelemetry();
  return {
    connected: wsConnected,
    connecting: wsConnecting,
    port: config.port,
    authMode: config.token ? "token" : authMode,
    killSwitchActive,
    policyMode: config.policyMode,
    redactSecrets: config.redactSecrets,
    userScriptsAvailable: isUserScriptsAvailable(),
    userscriptEngine: userscriptManager.getEngineMode(),
    chromeVersion: detectChromeMajorVersion(),
    attachedTabIds: Array.from(attachedSet),
    tabs: operatorTabs,
    scripts: userscriptManager.list(),
    mockRulesCount: telemetry.mockRulesCount,
    wsFramesCount: telemetry.wsFramesCount,
    scriptsParsedCount: telemetry.scriptsParsedCount,
    lastAuditReport,
    auditLog: auditBuffer.toArray().slice().reverse(),
    lastError,
  };
}

async function broadcastStateToPanel(): Promise<void> {
  const snapshot = await buildStateSnapshot();
  await chrome.runtime
    .sendMessage({
      target: "sidepanel",
      type: "PANEL_STATE_UPDATE",
      state: snapshot,
    })
    .catch(() => undefined);
}

function recordAudit(event: Omit<AuditEvent, "id" | "timestamp">): void {
  auditBuffer.push({
    id: `aud_${auditSeq++}`,
    timestamp: Date.now(),
    ...event,
  });
  void broadcastStateToPanel();
}

async function dispatchRpc(req: RpcRequest): Promise<unknown> {
  const started = performance.now();
  const params = (req.params ?? {}) as Record<string, unknown>;
  const tabId = typeof params.tabId === "number" ? params.tabId : undefined;

  if (killSwitchActive) {
    const errMsg =
      "Kill-switch is active in bySwift DevTools side panel. Click 'Resume Agent' to allow MCP commands.";
    recordAudit({
      method: req.method,
      tabId,
      durationMs: Math.round(performance.now() - started),
      ok: false,
      summary: "Blocked by Kill Switch",
      errorMessage: errMsg,
    });
    throw new Error(errMsg);
  }

  try {
    let result: unknown;
    switch (req.method) {
      case "tabs_list":
        result = await cdpManager.listTabs(Boolean(params.attachedOnly));
        break;
      case "tab_attach":
        result = await cdpManager.attachTab(
          params as {
            tabId?: number;
            url?: string;
            enableDomains?: ("console" | "network" | "dom" | "page")[];
          },
          false
        );
        break;
      case "tab_detach":
        result = await cdpManager.detachTab(Number(params.tabId));
        break;
      case "tab_navigate":
        result = await cdpManager.navigateTab(
          params as {
            tabId: number;
            url?: string;
            action?: "goto" | "reload" | "back" | "forward";
            ignoreCache?: boolean;
            waitUntil?: "none" | "load" | "networkIdle";
            timeoutMs?: number;
          }
        );
        break;
      case "console_read":
        result = cdpManager.readConsole(
          params as {
            tabId: number;
            level?: "all" | "log" | "info" | "warn" | "error" | "debug";
            search?: string;
            sinceId?: number;
            limit?: number;
          }
        );
        break;
      case "console_clear":
        result = cdpManager.clearConsole(Number(params.tabId));
        break;
      case "runtime_eval":
        result = await cdpManager.evalRuntime(
          params as {
            tabId: number;
            expression: string;
            awaitPromise?: boolean;
            returnByValue?: boolean;
            maxOutputChars?: number;
          }
        );
        break;
      case "network_list":
        result = cdpManager.listNetwork(
          params as {
            tabId: number;
            urlRegex?: string;
            method?: string;
            statusMin?: number;
            statusMax?: number;
            resourceType?: string;
            failedOnly?: boolean;
            limit?: number;
          }
        );
        break;
      case "network_detail":
        result = await cdpManager.getNetworkDetail(
          params as {
            tabId: number;
            requestId: string;
            includeBody?: boolean;
            maxBodyChars?: number;
          }
        );
        break;
      case "dom_query":
        result = await cdpManager.queryDom(
          params as {
            tabId: number;
            selector: string;
            mode?: "css" | "xpath";
            limit?: number;
            includeOuterHtml?: boolean;
            maxHtmlChars?: number;
          }
        );
        break;
      case "page_screenshot":
        result = await cdpManager.captureScreenshot(
          params as {
            tabId: number;
            format?: "png" | "jpeg" | "webp";
            quality?: number;
            fullPage?: boolean;
            selector?: string;
          }
        );
        break;
      case "cdp_raw":
        result = await cdpManager.sendRawCdp(
          params as {
            tabId: number;
            method: string;
            params?: Record<string, unknown>;
          }
        );
        break;
      case "userscript_list": {
        await userscriptManager.init();
        const scripts = userscriptManager.list({
          enabledOnly: Boolean(params.enabledOnly),
          matchUrl: typeof params.matchUrl === "string" ? params.matchUrl : undefined,
        });
        result = {
          engine: userscriptManager.getEngineMode(),
          count: scripts.length,
          scripts,
        };
        break;
      }
      case "userscript_upsert":
        result = await userscriptManager.upsert(
          params as {
            id?: string;
            name?: string;
            description?: string;
            matches?: string[];
            excludes?: string[];
            runAt?: UserScriptRunAt;
            world?: UserScriptWorld;
            enabled?: boolean;
            code?: string;
            css?: string;
            removeSelectors?: string[];
            unlockScroll?: boolean;
            rawTampermonkeySource?: string;
            injectNow?: boolean;
          }
        );
        break;
      case "userscript_manage":
        result = await userscriptManager.manage(
          params as {
            id: string;
            action: "enable" | "disable" | "delete" | "rollback" | "run_now";
          }
        );
        break;
      case "userscript_logs":
        result = {
          logs: userscriptManager.getLogs(
            typeof params.scriptId === "string" ? params.scriptId : undefined,
            typeof params.limit === "number" ? params.limit : 50
          ),
        };
        break;
      case "network_mock_set":
        result = await cdpManager.setNetworkMock(
          params as {
            tabId: number;
            id?: string;
            urlPattern: string;
            method?: string;
            action: "mock" | "block" | "modifyHeaders";
            status?: number;
            headers?: Record<string, string>;
            body?: string;
            enabled?: boolean;
          }
        );
        break;
      case "network_mock_manage":
        result = await cdpManager.manageNetworkMock(
          params as {
            tabId: number;
            action: "list" | "toggle" | "delete" | "clear";
            id?: string;
            enabled?: boolean;
          }
        );
        break;
      case "page_interact":
        result = await cdpManager.interactPage(
          params as {
            tabId: number;
            action: "click" | "type" | "key" | "hover" | "scroll";
            selector?: string;
            x?: number;
            y?: number;
            text?: string;
            key?: string;
            deltaY?: number;
            clearFirst?: boolean;
          }
        );
        break;
      case "storage_manage":
        result = await cdpManager.manageStorage(
          params as {
            tabId: number;
            store: "localStorage" | "sessionStorage" | "cookies";
            action: "list" | "get" | "set" | "delete" | "clear";
            key?: string;
            value?: string;
            url?: string;
          }
        );
        break;
      case "sources_list":
        result = await cdpManager.listSources(
          params as { tabId: number; urlRegex?: string; limit?: number }
        );
        break;
      case "sources_search":
        result = await cdpManager.searchSources(
          params as {
            tabId: number;
            query: string;
            isRegex?: boolean;
            caseSensitive?: boolean;
            urlRegex?: string;
            maxMatches?: number;
          }
        );
        break;
      case "sources_read":
        result = await cdpManager.readSource(
          params as {
            tabId: number;
            scriptId: string;
            startLine?: number;
            endLine?: number;
            maxChars?: number;
            prettyPrintMinified?: boolean;
          }
        );
        break;
      case "debugger_breakpoint":
        result = await cdpManager.manageBreakpoint(
          params as {
            tabId: number;
            action: "set_line" | "set_xhr" | "remove" | "list";
            url?: string;
            urlRegex?: string;
            lineNumber?: number;
            columnNumber?: number;
            condition?: string;
            urlSubstring?: string;
            breakpointId?: string;
          }
        );
        break;
      case "debugger_control":
        result = await cdpManager.controlDebugger(
          params as {
            tabId: number;
            action: "pause" | "resume" | "stepOver" | "stepInto" | "stepOut" | "setPauseOnExceptions";
            state?: "none" | "uncaught" | "all";
          }
        );
        break;
      case "debugger_inspect_frame":
        result = await cdpManager.inspectPausedFrame(
          params as {
            tabId: number;
            callFrameIndex?: number;
            expression?: string;
            includeScopes?: boolean;
          }
        );
        break;
      case "websocket_frames":
        result = cdpManager.listWebSocketFrames(
          params as {
            tabId: number;
            urlRegex?: string;
            direction?: "all" | "sent" | "received";
            limit?: number;
          }
        );
        break;
      case "network_replay":
        result = await cdpManager.replayNetworkRequest(
          params as {
            tabId: number;
            requestId?: string;
            url?: string;
            method?: string;
            headers?: Record<string, string>;
            body?: string;
            credentials?: "include" | "same-origin" | "omit";
            maxBodyChars?: number;
          }
        );
        break;
      case "security_audit": {
        const report = await cdpManager.runSecurityAudit(
          params as {
            tabId: number;
            includeSecretsScan?: boolean;
            includeSourceMaps?: boolean;
            includeJwtDecode?: boolean;
          }
        );
        lastAuditReport = report;
        void broadcastStateToPanel();
        result = report;
        break;
      }
      case "api_surface_map":
        result = await cdpManager.mapApiSurface(
          params as { tabId: number; scanLoadedScripts?: boolean; maxEndpoints?: number }
        );
        break;
      case "devtools_batch": {
        const steps = Array.isArray(params.steps)
          ? (params.steps as Array<{ method: string; params?: Record<string, unknown> }>)
          : [];
        if (steps.length > 15) {
          throw new Error("devtools_batch supports at most 15 steps per call.");
        }
        const stopOnError = params.stopOnError !== false;
        const stepResults: Array<{
          index: number;
          method: string;
          ok: boolean;
          result?: unknown;
          error?: string;
        }> = [];
        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]!;
          if (step.method === "devtools_batch") {
            throw new Error("Nested devtools_batch calls are not permitted.");
          }
          try {
            const subRes = await dispatchRpc({
              jsonrpc: "2.0",
              id: `${req.id}.${i}`,
              method: step.method,
              params: step.params ?? {},
            });
            stepResults.push({ index: i, method: step.method, ok: true, result: subRes });
          } catch (stepErr) {
            const msg = stepErr instanceof Error ? stepErr.message : String(stepErr);
            stepResults.push({ index: i, method: step.method, ok: false, error: msg });
            if (stopOnError) break;
          }
        }
        result = {
          completed: stepResults.length,
          total: steps.length,
          results: stepResults,
        };
        break;
      }
      default:
        throw new Error(`Unknown RPC method: ${req.method}`);
    }

    const durationMs = Math.round(performance.now() - started);
    recordAudit({
      method: req.method,
      tabId,
      durationMs,
      ok: true,
      summary: tabId !== undefined ? `tab #${tabId}` : "global",
    });
    return result;
  } catch (err) {
    const durationMs = Math.round(performance.now() - started);
    const errorMessage = err instanceof Error ? err.message : String(err);
    recordAudit({
      method: req.method,
      tabId,
      durationMs,
      ok: false,
      summary: tabId !== undefined ? `tab #${tabId}` : "global",
      errorMessage,
    });
    throw err;
  }
}

async function init(): Promise<void> {
  await loadConfig();
  await userscriptManager.init();

  if (chrome.sidePanel?.setPanelBehavior) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
  }

  chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  await pushConnectToOffscreen(false);
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "byswift-keepalive") {
    port.onDisconnect.addListener(() => {
      // Offscreen reconnects automatically
    });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  void init();
});

chrome.runtime.onStartup.addListener(() => {
  void init();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE_ALARM) {
    void ensureOffscreenDocument().then(() => {
      if (!wsConnected && !wsConnecting) {
        return pushConnectToOffscreen(false);
      }
      return undefined;
    });
  }
});

if (chrome.webNavigation?.onCommitted) {
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0 && details.tabId >= 0 && details.url) {
      void userscriptManager.applyToTab(details.tabId, details.url);
    }
  });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if ((changeInfo.status === "loading" || changeInfo.status === "complete") && tab.url) {
    void userscriptManager.applyToTab(tabId, tab.url);
  }
  if (changeInfo.status === "complete" || changeInfo.title || changeInfo.url) {
    void broadcastStateToPanel();
  }
});

chrome.tabs.onActivated.addListener(() => {
  void broadcastStateToPanel();
});

chrome.tabs.onRemoved.addListener(() => {
  void broadcastStateToPanel();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") {
    return false;
  }

  const msg = message as Record<string, unknown>;

  if (msg.target && msg.target !== "background") {
    return false;
  }

  switch (msg.type) {
    case "OFFSCREEN_READY": {
      void loadConfig().then(() => {
        sendResponse({
          port: config.port,
          token: config.token,
          extensionVersion: chrome.runtime.getManifest().version,
        });
      });
      return true;
    }

    case "OFFSCREEN_STATUS": {
      wsConnected = Boolean(msg.connected);
      wsConnecting = Boolean(msg.connecting);
      authMode = msg.authMode === "token" ? "token" : "auto";
      lastError = typeof msg.lastError === "string" ? msg.lastError : undefined;

      const upgradedToken = typeof msg.fullToken === "string" ? msg.fullToken : undefined;
      if (upgradedToken && upgradedToken !== config.token) {
        void saveConfig({ token: upgradedToken }).then(() => broadcastStateToPanel());
      } else {
        void broadcastStateToPanel();
      }
      sendResponse({ ok: true });
      return false;
    }

    case "BRIDGE_RPC_REQUEST": {
      const req = msg.request as RpcRequest;
      void dispatchRpc(req)
        .then((result) => {
          sendResponse({ ok: true, result });
        })
        .catch((err) => {
          sendResponse({
            ok: false,
            code: -32000,
            message: err instanceof Error ? err.message : String(err),
          });
        });
      return true;
    }

    case "PANEL_GET_STATE": {
      void loadConfig()
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state, hasToken: Boolean(config.token) }));
      return true;
    }

    case "PANEL_SET_CONFIG": {
      const port = typeof msg.port === "number" ? msg.port : config.port;
      const token = typeof msg.token === "string" ? msg.token.trim() : config.token;
      const policyMode: PolicyMode =
        msg.policyMode === "strict" || msg.policyMode === "standard"
          ? msg.policyMode
          : config.policyMode;
      const redactSecrets =
        typeof msg.redactSecrets === "boolean" ? msg.redactSecrets : config.redactSecrets;
      const connChanged = port !== config.port || token !== config.token;

      void saveConfig({ port, token, policyMode, redactSecrets })
        .then(() => (connChanged ? pushConnectToOffscreen(true) : undefined))
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    case "PANEL_ATTACH_TAB": {
      const tabId = Number(msg.tabId);
      void cdpManager
        .attachTab({ tabId }, true)
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    case "PANEL_DETACH_TAB": {
      const tabId = Number(msg.tabId);
      void cdpManager
        .detachTab(tabId)
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    case "PANEL_KILL_SWITCH": {
      killSwitchActive = true;
      void cdpManager
        .detachAll()
        .then((detachedCount) => {
          recordAudit({
            method: "kill_switch",
            durationMs: 0,
            ok: true,
            summary: `Stopped & detached ${detachedCount} tab(s)`,
          });
          return buildStateSnapshot();
        })
        .then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    case "PANEL_RESUME": {
      killSwitchActive = false;
      void broadcastStateToPanel()
        .then(() => buildStateSnapshot())
        .then((state) => {
          sendResponse({ ok: true, state });
        });
      return true;
    }

    case "PANEL_CLEAR_AUDIT": {
      auditBuffer.clear();
      void buildStateSnapshot().then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    case "PANEL_RECONNECT": {
      void pushConnectToOffscreen(true)
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    case "PANEL_UPSERT_SCRIPT": {
      const payload = (msg.script ?? {}) as Record<string, unknown>;
      void userscriptManager
        .upsert(
          payload as {
            id?: string;
            name?: string;
            description?: string;
            matches?: string[];
            excludes?: string[];
            runAt?: UserScriptRunAt;
            world?: UserScriptWorld;
            enabled?: boolean;
            code?: string;
            css?: string;
            removeSelectors?: string[];
            unlockScroll?: boolean;
            rawTampermonkeySource?: string;
            injectNow?: boolean;
          }
        )
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    case "PANEL_MANAGE_SCRIPT": {
      const id = String(msg.id ?? "");
      const action = String(msg.action ?? "") as
        | "enable"
        | "disable"
        | "delete"
        | "rollback"
        | "run_now";
      void userscriptManager
        .manage({ id, action })
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          })
        );
      return true;
    }

    case "PANEL_EXPORT_SCRIPT": {
      const id = String(msg.id ?? "");
      void userscriptManager.init().then(() => {
        const script = userscriptManager.list().find((s) => s.id === id);
        if (!script) {
          sendResponse({ ok: false, error: "Script not found" });
          return;
        }
        sendResponse({
          ok: true,
          filename: `${script.id}.user.js`,
          content: serializeTampermonkey(script),
        });
      });
      return true;
    }

    case "PANEL_OPEN_EXT_DETAILS": {
      void chrome.tabs
        .create({ url: `chrome://extensions/?id=${chrome.runtime.id}` })
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }

    case "PANEL_RUN_AUDIT": {
      void (async () => {
        try {
          const requestedTabId = typeof msg.tabId === "number" ? msg.tabId : undefined;
          let targetTabId = requestedTabId;
          if (targetTabId === undefined) {
            const activeTabs = await chrome.tabs.query({ active: true, currentWindow: true });
            targetTabId = activeTabs[0]?.id;
          }
          if (targetTabId === undefined) {
            throw new Error("No active browser tab found to audit.");
          }
          if (!cdpManager.getAttachedTabIds().includes(targetTabId)) {
            await cdpManager.attachTab({ tabId: targetTabId }, true);
          }
          const report = await cdpManager.runSecurityAudit({
            tabId: targetTabId,
            includeSecretsScan: true,
            includeSourceMaps: true,
            includeJwtDecode: true,
          });
          lastAuditReport = report;
          recordAudit({
            method: "security_audit",
            tabId: targetTabId,
            durationMs: 0,
            ok: true,
            summary: `Score ${report.score}/100 (${report.findings.length} findings)`,
          });
          const state = await buildStateSnapshot();
          sendResponse({ ok: true, state, report });
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })();
      return true;
    }

    case "PANEL_EXPORT_REPORT": {
      if (!lastAuditReport) {
        sendResponse({ ok: false, error: "Run Passive Audit first to generate a report." });
        return false;
      }
      const hostname = (() => {
        try {
          return new URL(lastAuditReport.url).hostname;
        } catch {
          return "report";
        }
      })();
      sendResponse({
        ok: true,
        filename: `byswift-secops-${hostname}.json`,
        content: JSON.stringify(lastAuditReport, null, 2),
      });
      return false;
    }

    case "PANEL_CLEAR_ALL_MOCKS": {
      void cdpManager
        .clearAllMocks()
        .then(() => buildStateSnapshot())
        .then((state) => sendResponse({ ok: true, state }));
      return true;
    }

    default:
      return false;
  }
});

void init();
