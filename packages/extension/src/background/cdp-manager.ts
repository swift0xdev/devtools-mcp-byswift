import type {
  BreakpointInfo,
  ConsoleEntry,
  ConsoleLevel,
  DomNodeMatch,
  DomainFlag,
  NetworkEntryDetail,
  NetworkEntrySummary,
  NetworkMockRule,
  PolicyMode,
  ScriptSourceInfo,
  SecurityAuditReport,
  SecurityFinding,
  TabInfo,
  WebSocketFrameEntry,
} from "@byswift/devtools-protocol";
import {
  auditCookies,
  auditCorsEntries,
  auditHeadersAndCsp,
  buildSecurityAuditReport,
  decodeJwtsPassive,
  extractEndpointsFromJs,
  scanClientSecrets,
  type SecretScanBlob,
} from "../secops/auditor.js";
import { isProtectedUrl, redactHeaders, truncateText } from "./policy.js";
import { RingBuffer } from "./ring-buffer.js";

interface StoredNetworkEntry extends NetworkEntrySummary {
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
  postData?: string;
  initiatorUrl?: string;
  initiatorLineNumber?: number;
  startTimestampSec?: number;
}

interface TabSession {
  tabId: number;
  attached: boolean;
  domains: Set<DomainFlag>;
  nextConsoleId: number;
  consoleEntries: RingBuffer<ConsoleEntry>;
  networkOrder: RingBuffer<string>;
  networkById: Map<string, StoredNetworkEntry>;
  inflightRequests: Set<string>;
  mockRules: Map<string, NetworkMockRule>;
  fetchEnabled: boolean;
  scriptsById: Map<string, ScriptSourceInfo>;
  breakpoints: Map<string, BreakpointInfo>;
  pausedCallFrames: Array<Record<string, unknown>>;
  pausedReason?: string;
  wsUrlById: Map<string, string>;
  wsFrames: RingBuffer<WebSocketFrameEntry>;
  nextWsFrameId: number;
}

const MAX_CONSOLE_ENTRIES = 500;
const MAX_NETWORK_ENTRIES = 500;
const MAX_WS_FRAMES = 200;
const MAX_SCRIPTS_PARSED = 1000;
const DEFAULT_DOMAINS: DomainFlag[] = ["console", "network", "dom", "page"];

function mapCdpHeaderRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k] = typeof v === "string" ? v : String(v);
  }
  return out;
}

function formatRemoteObjectArg(arg: {
  type?: string;
  subtype?: string;
  value?: unknown;
  description?: string;
  unserializableValue?: string;
}): string {
  if ("value" in arg && arg.value !== undefined) {
    if (typeof arg.value === "string") {
      return arg.value;
    }
    try {
      return JSON.stringify(arg.value);
    } catch {
      return String(arg.value);
    }
  }
  if (arg.unserializableValue) {
    return arg.unserializableValue;
  }
  if (arg.description) {
    return arg.description;
  }
  return `[${arg.type ?? "unknown"}${arg.subtype ? `:${arg.subtype}` : ""}]`;
}

function formatStackTrace(stackTrace: unknown): string | undefined {
  if (!stackTrace || typeof stackTrace !== "object") {
    return undefined;
  }
  const frames = (stackTrace as { callFrames?: Array<Record<string, unknown>> }).callFrames;
  if (!Array.isArray(frames) || frames.length === 0) {
    return undefined;
  }
  return frames
    .slice(0, 8)
    .map((f) => {
      const fn = (f.functionName as string) || "(anonymous)";
      const url = (f.url as string) || "<eval>";
      const line = typeof f.lineNumber === "number" ? f.lineNumber + 1 : 0;
      const col = typeof f.columnNumber === "number" ? f.columnNumber + 1 : 0;
      return `  at ${fn} (${url}:${line}:${col})`;
    })
    .join("\n");
}

export class CdpManager {
  private readonly sessions = new Map<number, TabSession>();
  private redactSecrets = true;
  private policyMode: PolicyMode = "standard";
  private onSessionsChanged?: () => void;

  constructor(onSessionsChanged?: () => void) {
    this.onSessionsChanged = onSessionsChanged;

    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (typeof source.tabId === "number") {
        this.handleCdpEvent(source.tabId, method, (params ?? {}) as Record<string, unknown>);
      }
    });

    chrome.debugger.onDetach.addListener((source) => {
      if (typeof source.tabId === "number" && this.sessions.has(source.tabId)) {
        this.sessions.delete(source.tabId);
        this.onSessionsChanged?.();
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      if (this.sessions.has(tabId)) {
        this.sessions.delete(tabId);
        this.onSessionsChanged?.();
      }
    });
  }

  setPolicy(options: { redactSecrets?: boolean; policyMode?: PolicyMode }): void {
    if (typeof options.redactSecrets === "boolean") {
      this.redactSecrets = options.redactSecrets;
    }
    if (options.policyMode) {
      this.policyMode = options.policyMode;
    }
  }

  getAttachedTabIds(): number[] {
    return Array.from(this.sessions.keys());
  }

  getTotalMockRulesCount(): number {
    let count = 0;
    for (const session of this.sessions.values()) {
      for (const rule of session.mockRules.values()) {
        if (rule.enabled) {
          count++;
        }
      }
    }
    return count;
  }

  getAggregateTelemetry(): {
    mockRulesCount: number;
    wsFramesCount: number;
    scriptsParsedCount: number;
  } {
    let wsFramesCount = 0;
    let scriptsParsedCount = 0;
    for (const session of this.sessions.values()) {
      wsFramesCount += session.wsFrames.length;
      scriptsParsedCount += session.scriptsById.size;
    }
    return {
      mockRulesCount: this.getTotalMockRulesCount(),
      wsFramesCount,
      scriptsParsedCount,
    };
  }

  async clearAllMocks(): Promise<number> {
    let cleared = 0;
    for (const [tabId, session] of this.sessions.entries()) {
      cleared += session.mockRules.size;
      session.mockRules.clear();
      await this.syncFetchDomain(tabId, session).catch(() => undefined);
    }
    this.onSessionsChanged?.();
    return cleared;
  }

  private requireSession(tabId: number): TabSession {
    const session = this.sessions.get(tabId);
    if (!session || !session.attached) {
      throw new Error(
        `Tab ${tabId} is not attached. Call tab_attach(tabId=${tabId}) or attach it in the bySwift side panel first.`
      );
    }
    return session;
  }

  private async sendCdp<T = unknown>(
    tabId: number,
    method: string,
    params?: Record<string, unknown>
  ): Promise<T> {
    return (await chrome.debugger.sendCommand({ tabId }, method, params)) as T;
  }

  private handleCdpEvent(tabId: number, method: string, params: Record<string, unknown>): void {
    const session = this.sessions.get(tabId);
    if (!session) {
      return;
    }

    if (method === "Runtime.consoleAPICalled") {
      const rawType = String(params.type ?? "log");
      const allowedLevels = new Set<ConsoleLevel>([
        "log",
        "info",
        "warn",
        "error",
        "debug",
        "trace",
        "dir",
        "table",
        "assert",
      ]);
      const level: ConsoleLevel =
        rawType === "warning"
          ? "warn"
          : allowedLevels.has(rawType as ConsoleLevel)
            ? (rawType as ConsoleLevel)
            : "log";

      const args = Array.isArray(params.args)
        ? (params.args as Array<Record<string, unknown>>)
        : [];
      const text = args.map((a) => formatRemoteObjectArg(a)).join(" ");
      const stack = params.stackTrace as
        | { callFrames?: Array<{ url?: string; lineNumber?: number; columnNumber?: number }> }
        | undefined;
      const topFrame = stack?.callFrames?.[0];

      session.consoleEntries.push({
        id: session.nextConsoleId++,
        timestamp: Date.now(),
        level,
        source: "console",
        text,
        url: topFrame?.url,
        lineNumber: typeof topFrame?.lineNumber === "number" ? topFrame.lineNumber + 1 : undefined,
        columnNumber:
          typeof topFrame?.columnNumber === "number" ? topFrame.columnNumber + 1 : undefined,
        stackTrace: level === "error" || level === "trace" ? formatStackTrace(stack) : undefined,
      });
      return;
    }

    if (method === "Runtime.exceptionThrown") {
      const details = (params.exceptionDetails ?? {}) as {
        text?: string;
        url?: string;
        lineNumber?: number;
        columnNumber?: number;
        stackTrace?: unknown;
        exception?: { description?: string; value?: unknown };
      };
      const exText =
        details.exception?.description ??
        (details.exception?.value !== undefined ? String(details.exception.value) : undefined) ??
        details.text ??
        "Uncaught exception";

      session.consoleEntries.push({
        id: session.nextConsoleId++,
        timestamp: Date.now(),
        level: "exception",
        source: "exception",
        text: exText,
        url: details.url,
        lineNumber: typeof details.lineNumber === "number" ? details.lineNumber + 1 : undefined,
        columnNumber:
          typeof details.columnNumber === "number" ? details.columnNumber + 1 : undefined,
        stackTrace: formatStackTrace(details.stackTrace),
      });
      return;
    }

    if (method === "Log.entryAdded") {
      const entry = (params.entry ?? {}) as {
        level?: string;
        text?: string;
        url?: string;
        lineNumber?: number;
      };
      const lvl: ConsoleLevel =
        entry.level === "error"
          ? "error"
          : entry.level === "warning"
            ? "warn"
            : entry.level === "info"
              ? "info"
              : "log";
      session.consoleEntries.push({
        id: session.nextConsoleId++,
        timestamp: Date.now(),
        level: lvl,
        source: "log",
        text: entry.text ?? "",
        url: entry.url,
        lineNumber: typeof entry.lineNumber === "number" ? entry.lineNumber + 1 : undefined,
      });
      return;
    }

    if (method === "Network.requestWillBeSent") {
      const requestId = String(params.requestId ?? "");
      if (!requestId) {
        return;
      }
      const req = (params.request ?? {}) as {
        url?: string;
        method?: string;
        headers?: Record<string, unknown>;
        postData?: string;
      };
      const initiator = (params.initiator ?? {}) as {
        type?: string;
        url?: string;
        lineNumber?: number;
        stack?: { callFrames?: Array<{ url?: string; lineNumber?: number }> };
      };
      const topInitiatorFrame = initiator.stack?.callFrames?.[0];

      if (!session.networkById.has(requestId)) {
        if (session.networkOrder.length >= MAX_NETWORK_ENTRIES) {
          const oldest = session.networkOrder.toArray()[0];
          if (oldest) {
            session.networkById.delete(oldest);
          }
        }
        session.networkOrder.push(requestId);
      }

      session.inflightRequests.add(requestId);
      session.networkById.set(requestId, {
        requestId,
        url: req.url ?? "",
        method: req.method ?? "GET",
        resourceType: String(params.type ?? "Other"),
        failed: false,
        startedAt: Date.now(),
        startTimestampSec: typeof params.timestamp === "number" ? params.timestamp : undefined,
        requestHeaders: mapCdpHeaderRecord(req.headers),
        responseHeaders: {},
        postData: typeof req.postData === "string" ? req.postData : undefined,
        initiatorType: initiator.type,
        initiatorUrl: initiator.url ?? topInitiatorFrame?.url,
        initiatorLineNumber:
          initiator.lineNumber ??
          (typeof topInitiatorFrame?.lineNumber === "number"
            ? topInitiatorFrame.lineNumber + 1
            : undefined),
      });
      return;
    }

    if (method === "Network.responseReceived") {
      const requestId = String(params.requestId ?? "");
      const existing = session.networkById.get(requestId);
      if (!existing) {
        return;
      }
      const resp = (params.response ?? {}) as {
        status?: number;
        statusText?: string;
        mimeType?: string;
        headers?: Record<string, unknown>;
      };
      existing.status = resp.status;
      existing.statusText = resp.statusText;
      existing.mimeType = resp.mimeType;
      existing.responseHeaders = mapCdpHeaderRecord(resp.headers);
      if (typeof params.type === "string") {
        existing.resourceType = params.type;
      }
      if (typeof resp.status === "number" && resp.status >= 400) {
        existing.failed = true;
      }
      return;
    }

    if (method === "Network.loadingFinished") {
      const requestId = String(params.requestId ?? "");
      session.inflightRequests.delete(requestId);
      const existing = session.networkById.get(requestId);
      if (!existing) {
        return;
      }
      if (typeof params.encodedDataLength === "number") {
        existing.encodedDataLength = params.encodedDataLength;
      }
      if (
        typeof params.timestamp === "number" &&
        typeof existing.startTimestampSec === "number"
      ) {
        existing.durationMs = Math.max(
          0,
          Math.round((params.timestamp - existing.startTimestampSec) * 1000)
        );
      }
      return;
    }

    if (method === "Fetch.requestPaused") {
      void this.handleFetchPaused(tabId, session, params);
      return;
    }

    if (method === "Debugger.scriptParsed") {
      const scriptId = String(params.scriptId ?? "");
      if (!scriptId) return;
      if (session.scriptsById.size >= MAX_SCRIPTS_PARSED) {
        const firstKey = session.scriptsById.keys().next().value;
        if (firstKey) session.scriptsById.delete(firstKey);
      }
      session.scriptsById.set(scriptId, {
        scriptId,
        url: String(params.url ?? ""),
        startLine: typeof params.startLine === "number" ? params.startLine : 0,
        endLine: typeof params.endLine === "number" ? params.endLine : 0,
        length: typeof params.length === "number" ? params.length : undefined,
        sourceMapUrl: typeof params.sourceMapURL === "string" && params.sourceMapURL ? params.sourceMapURL : undefined,
        isModule: Boolean(params.isModule),
      });
      return;
    }

    if (method === "Debugger.paused") {
      session.pausedCallFrames = Array.isArray(params.callFrames)
        ? (params.callFrames as Array<Record<string, unknown>>)
        : [];
      session.pausedReason = typeof params.reason === "string" ? params.reason : "paused";
      return;
    }

    if (method === "Debugger.resumed") {
      session.pausedCallFrames = [];
      session.pausedReason = undefined;
      return;
    }

    if (method === "Network.webSocketCreated") {
      const reqId = String(params.requestId ?? "");
      const url = String(params.url ?? "");
      if (reqId) session.wsUrlById.set(reqId, url);
      return;
    }

    if (method === "Network.webSocketFrameSent" || method === "Network.webSocketFrameReceived") {
      const reqId = String(params.requestId ?? "");
      const resp = (params.response ?? {}) as { opcode?: number; payloadData?: string };
      const rawPayload = typeof resp.payloadData === "string" ? resp.payloadData : "";
      const trunc = truncateText(rawPayload, 4000);
      session.wsFrames.push({
        id: session.nextWsFrameId++,
        requestId: reqId,
        url: session.wsUrlById.get(reqId) ?? "",
        direction: method === "Network.webSocketFrameSent" ? "sent" : "received",
        opcode: typeof resp.opcode === "number" ? resp.opcode : 1,
        payload: trunc.value,
        truncated: trunc.truncated,
        timestamp: Date.now(),
      });
      return;
    }

    if (method === "Network.loadingFailed") {
      const requestId = String(params.requestId ?? "");
      session.inflightRequests.delete(requestId);
      const existing = session.networkById.get(requestId);
      if (!existing) {
        return;
      }
      existing.failed = true;
      existing.failureText = String(params.errorText ?? "Failed");
      if (
        typeof params.timestamp === "number" &&
        typeof existing.startTimestampSec === "number"
      ) {
        existing.durationMs = Math.max(
          0,
          Math.round((params.timestamp - existing.startTimestampSec) * 1000)
        );
      }
    }
  }

  async listTabs(attachedOnly = false): Promise<{ tabs: TabInfo[] }> {
    const rawTabs = await chrome.tabs.query({});
    const tabs: TabInfo[] = [];

    for (const tab of rawTabs) {
      if (typeof tab.id !== "number") {
        continue;
      }
      const session = this.sessions.get(tab.id);
      const attached = Boolean(session?.attached);
      if (attachedOnly && !attached) {
        continue;
      }
      if (this.policyMode === "strict" && !attached) {
        continue;
      }
      tabs.push({
        tabId: tab.id,
        windowId: tab.windowId,
        title: tab.title ?? "",
        url: tab.url ?? "",
        active: Boolean(tab.active),
        attached,
        protected: isProtectedUrl(tab.url),
        domains: session ? Array.from(session.domains) : [],
      });
    }

    return { tabs };
  }

  async attachTab(
    params: {
      tabId?: number;
      url?: string;
      enableDomains?: DomainFlag[];
    },
    bypassStrictPolicy = false
  ): Promise<{ tabId: number; url: string; title: string; domains: DomainFlag[] }> {
    let targetTabId = params.tabId;

    if (targetTabId === undefined) {
      if (!params.url) {
        throw new Error("Provide either tabId or url to attach.");
      }
      if (isProtectedUrl(params.url)) {
        throw new Error(`Refused to open protected URL: ${params.url}`);
      }
      const created = await chrome.tabs.create({ url: params.url, active: true });
      if (typeof created.id !== "number") {
        throw new Error("Failed to create new browser tab.");
      }
      targetTabId = created.id;
    }

    const tab = await chrome.tabs.get(targetTabId);
    if (isProtectedUrl(tab.url)) {
      throw new Error(`Refused to attach debugger to protected URL: ${tab.url}`);
    }

    if (this.policyMode === "strict" && !bypassStrictPolicy && !this.sessions.has(targetTabId)) {
      throw new Error(
        `Strict Per-Tab Opt-In is active: attach tab ${targetTabId} manually from the bySwift side panel first.`
      );
    }

    let session = this.sessions.get(targetTabId);
    if (!session) {
      await chrome.debugger.attach({ tabId: targetTabId }, "1.3");
      session = {
        tabId: targetTabId,
        attached: true,
        domains: new Set<DomainFlag>(),
        nextConsoleId: 1,
        consoleEntries: new RingBuffer<ConsoleEntry>(MAX_CONSOLE_ENTRIES),
        networkOrder: new RingBuffer<string>(MAX_NETWORK_ENTRIES),
        networkById: new Map<string, StoredNetworkEntry>(),
        inflightRequests: new Set<string>(),
        mockRules: new Map<string, NetworkMockRule>(),
        fetchEnabled: false,
        scriptsById: new Map<string, ScriptSourceInfo>(),
        breakpoints: new Map<string, BreakpointInfo>(),
        pausedCallFrames: [],
        wsUrlById: new Map<string, string>(),
        wsFrames: new RingBuffer<WebSocketFrameEntry>(MAX_WS_FRAMES),
        nextWsFrameId: 1,
      };
      this.sessions.set(targetTabId, session);
    }

    const domains = params.enableDomains?.length ? params.enableDomains : DEFAULT_DOMAINS;
    for (const domain of domains) {
      if (session.domains.has(domain)) {
        continue;
      }
      if (domain === "console") {
        await this.sendCdp(targetTabId, "Runtime.enable");
        await this.sendCdp(targetTabId, "Log.enable").catch(() => undefined);
      } else if (domain === "network") {
        await this.sendCdp(targetTabId, "Network.enable", {
          maxTotalBufferSize: 10_000_000,
          maxResourceBufferSize: 5_000_000,
        });
      } else if (domain === "dom") {
        await this.sendCdp(targetTabId, "DOM.enable");
      } else if (domain === "page") {
        await this.sendCdp(targetTabId, "Page.enable");
      } else if (domain === "debugger") {
        await this.sendCdp(targetTabId, "Debugger.enable");
      }
      session.domains.add(domain);
    }

    this.onSessionsChanged?.();
    const updatedTab = await chrome.tabs.get(targetTabId);
    return {
      tabId: targetTabId,
      url: updatedTab.url ?? "",
      title: updatedTab.title ?? "",
      domains: Array.from(session.domains),
    };
  }

  async detachTab(tabId: number): Promise<{ tabId: number; detached: boolean }> {
    const existed = this.sessions.delete(tabId);
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Already detached or tab closed
    }
    this.onSessionsChanged?.();
    return { tabId, detached: existed };
  }

  async detachAll(): Promise<number> {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      await this.detachTab(id);
    }
    return ids.length;
  }

  async navigateTab(params: {
    tabId: number;
    url?: string;
    action?: "goto" | "reload" | "back" | "forward";
    ignoreCache?: boolean;
    waitUntil?: "none" | "load" | "networkIdle";
    timeoutMs?: number;
  }): Promise<{ tabId: number; url: string; title: string; readyState: string }> {
    const session = this.requireSession(params.tabId);
    await this.sendCdp(params.tabId, "Page.enable");
    session.domains.add("page");

    const action = params.action ?? "goto";
    if (action === "goto") {
      if (!params.url) {
        throw new Error("tab_navigate with action='goto' requires a url.");
      }
      if (isProtectedUrl(params.url)) {
        throw new Error(`Refused to navigate to protected URL: ${params.url}`);
      }
      await this.sendCdp(params.tabId, "Page.navigate", { url: params.url });
    } else if (action === "reload") {
      await this.sendCdp(params.tabId, "Page.reload", {
        ignoreCache: Boolean(params.ignoreCache),
      });
    } else {
      const history = await this.sendCdp<{
        currentIndex: number;
        entries: Array<{ id: number }>;
      }>(params.tabId, "Page.getNavigationHistory");
      const delta = action === "back" ? -1 : 1;
      const target = history.entries[history.currentIndex + delta];
      if (!target) {
        throw new Error(`Cannot navigate ${action}: no history entry available.`);
      }
      await this.sendCdp(params.tabId, "Page.navigateToHistoryEntry", { entryId: target.id });
    }

    const waitUntil = params.waitUntil ?? "load";
    const timeoutMs = params.timeoutMs ?? 15000;
    const deadline = Date.now() + timeoutMs;

    if (waitUntil !== "none") {
      await new Promise((r) => setTimeout(r, 150));
      let idleStreak = 0;
      while (Date.now() < deadline) {
        const evalRes = await this.sendCdp<{
          result?: { value?: string };
        }>(params.tabId, "Runtime.evaluate", {
          expression: "document.readyState",
          returnByValue: true,
        }).catch(() => null);
        const readyState = evalRes?.result?.value ?? "loading";
        if (waitUntil === "load" && (readyState === "complete" || readyState === "interactive")) {
          if (readyState === "complete") {
            break;
          }
        }
        if (waitUntil === "networkIdle" && readyState === "complete") {
          if (session.inflightRequests.size === 0) {
            idleStreak++;
            if (idleStreak >= 3) {
              break;
            }
          } else {
            idleStreak = 0;
          }
        }
        await new Promise((r) => setTimeout(r, 150));
      }
    }

    const tab = await chrome.tabs.get(params.tabId);
    const stateRes = await this.sendCdp<{ result?: { value?: string } }>(
      params.tabId,
      "Runtime.evaluate",
      { expression: "document.readyState", returnByValue: true }
    ).catch(() => null);

    return {
      tabId: params.tabId,
      url: tab.url ?? "",
      title: tab.title ?? "",
      readyState: stateRes?.result?.value ?? "unknown",
    };
  }

  readConsole(params: {
    tabId: number;
    level?: "all" | "log" | "info" | "warn" | "error" | "debug";
    search?: string;
    sinceId?: number;
    limit?: number;
  }): { tabId: number; totalBuffered: number; entries: ConsoleEntry[] } {
    const session = this.requireSession(params.tabId);
    const all = session.consoleEntries.toArray();
    const searchLower = params.search?.toLowerCase();

    const filtered = all.filter((entry) => {
      if (typeof params.sinceId === "number" && entry.id <= params.sinceId) {
        return false;
      }
      if (params.level && params.level !== "all") {
        if (params.level === "error") {
          if (entry.level !== "error" && entry.level !== "exception") {
            return false;
          }
        } else if (entry.level !== params.level) {
          return false;
        }
      }
      if (searchLower) {
        const hay = `${entry.text} ${entry.url ?? ""}`.toLowerCase();
        if (!hay.includes(searchLower)) {
          return false;
        }
      }
      return true;
    });

    const limit = params.limit ?? 50;
    const entries = filtered.slice(-limit);
    return {
      tabId: params.tabId,
      totalBuffered: all.length,
      entries,
    };
  }

  clearConsole(tabId: number): { tabId: number; cleared: boolean } {
    const session = this.requireSession(tabId);
    session.consoleEntries.clear();
    return { tabId, cleared: true };
  }

  async evalRuntime(params: {
    tabId: number;
    expression: string;
    awaitPromise?: boolean;
    returnByValue?: boolean;
    maxOutputChars?: number;
  }): Promise<{
    tabId: number;
    ok: boolean;
    result?: unknown;
    truncated?: boolean;
    originalLength?: number;
    exception?: string;
  }> {
    this.requireSession(params.tabId);
    const response = await this.sendCdp<{
      result?: {
        type?: string;
        subtype?: string;
        value?: unknown;
        description?: string;
        objectId?: string;
      };
      exceptionDetails?: {
        text?: string;
        exception?: { description?: string };
      };
    }>(params.tabId, "Runtime.evaluate", {
      expression: params.expression,
      awaitPromise: params.awaitPromise ?? true,
      returnByValue: params.returnByValue ?? true,
      generatePreview: true,
    });

    if (response.exceptionDetails) {
      return {
        tabId: params.tabId,
        ok: false,
        exception:
          response.exceptionDetails.exception?.description ??
          response.exceptionDetails.text ??
          "Runtime exception",
      };
    }

    const maxChars = params.maxOutputChars ?? 12000;
    const rawVal =
      response.result && "value" in response.result
        ? response.result.value
        : response.result?.description ?? `[${response.result?.type ?? "undefined"}]`;

    const serialized =
      typeof rawVal === "string"
        ? rawVal
        : (() => {
            try {
              return JSON.stringify(rawVal);
            } catch {
              return String(rawVal);
            }
          })();

    if (typeof serialized === "string" && serialized.length > maxChars) {
      const trunc = truncateText(serialized, maxChars);
      return {
        tabId: params.tabId,
        ok: true,
        result: trunc.value,
        truncated: true,
        originalLength: trunc.originalLength,
      };
    }

    return {
      tabId: params.tabId,
      ok: true,
      result: rawVal,
      truncated: false,
    };
  }

  listNetwork(params: {
    tabId: number;
    urlRegex?: string;
    method?: string;
    statusMin?: number;
    statusMax?: number;
    resourceType?: string;
    failedOnly?: boolean;
    limit?: number;
  }): { tabId: number; totalBuffered: number; requests: NetworkEntrySummary[] } {
    const session = this.requireSession(params.tabId);
    const regex = params.urlRegex ? new RegExp(params.urlRegex, "i") : null;
    const methodFilter = params.method?.toUpperCase();
    const typeFilter = params.resourceType?.toLowerCase();

    const ordered = session.networkOrder
      .toArray()
      .map((id) => session.networkById.get(id))
      .filter((item): item is StoredNetworkEntry => Boolean(item));

    const filtered = ordered.filter((entry) => {
      if (regex && !regex.test(entry.url)) {
        return false;
      }
      if (methodFilter && entry.method.toUpperCase() !== methodFilter) {
        return false;
      }
      if (typeof params.statusMin === "number" && (entry.status ?? 0) < params.statusMin) {
        return false;
      }
      if (typeof params.statusMax === "number" && (entry.status ?? 999) > params.statusMax) {
        return false;
      }
      if (typeFilter && entry.resourceType.toLowerCase() !== typeFilter) {
        return false;
      }
      if (params.failedOnly && !entry.failed && (entry.status ?? 200) < 400) {
        return false;
      }
      return true;
    });

    const limit = params.limit ?? 50;
    const requests: NetworkEntrySummary[] = filtered.slice(-limit).map((e) => ({
      requestId: e.requestId,
      url: e.url,
      method: e.method,
      resourceType: e.resourceType,
      status: e.status,
      statusText: e.statusText,
      mimeType: e.mimeType,
      failed: e.failed,
      failureText: e.failureText,
      startedAt: e.startedAt,
      durationMs: e.durationMs,
      encodedDataLength: e.encodedDataLength,
      initiatorType: e.initiatorType,
    }));

    return {
      tabId: params.tabId,
      totalBuffered: ordered.length,
      requests,
    };
  }

  async getNetworkDetail(params: {
    tabId: number;
    requestId: string;
    includeBody?: boolean;
    maxBodyChars?: number;
  }): Promise<NetworkEntryDetail> {
    const session = this.requireSession(params.tabId);
    const entry = session.networkById.get(params.requestId);
    if (!entry) {
      throw new Error(`Request '${params.requestId}' not found in tab ${params.tabId} buffer.`);
    }

    const maxBodyChars = params.maxBodyChars ?? 12000;
    let postData = entry.postData;
    let postDataTruncated = false;
    if (postData && postData.length > maxBodyChars) {
      const t = truncateText(postData, maxBodyChars);
      postData = t.value;
      postDataTruncated = true;
    }

    let responseBody: string | undefined;
    let responseBodyBase64 = false;
    let responseBodyTruncated = false;
    let responseBodyOriginalLength: number | undefined;

    if (params.includeBody !== false) {
      try {
        const bodyRes = await this.sendCdp<{ body?: string; base64Encoded?: boolean }>(
          params.tabId,
          "Network.getResponseBody",
          { requestId: params.requestId }
        );
        if (typeof bodyRes.body === "string") {
          responseBodyBase64 = Boolean(bodyRes.base64Encoded);
          const t = truncateText(bodyRes.body, maxBodyChars);
          responseBody = t.value;
          responseBodyTruncated = t.truncated;
          responseBodyOriginalLength = t.originalLength;
        }
      } catch {
        // Response body unavailable (e.g., preflight, redirect, or evicted from CDP cache)
      }
    }

    return {
      requestId: entry.requestId,
      url: entry.url,
      method: entry.method,
      resourceType: entry.resourceType,
      status: entry.status,
      statusText: entry.statusText,
      mimeType: entry.mimeType,
      failed: entry.failed,
      failureText: entry.failureText,
      startedAt: entry.startedAt,
      durationMs: entry.durationMs,
      encodedDataLength: entry.encodedDataLength,
      initiatorType: entry.initiatorType,
      initiatorUrl: entry.initiatorUrl,
      initiatorLineNumber: entry.initiatorLineNumber,
      requestHeaders: redactHeaders(entry.requestHeaders, this.redactSecrets),
      responseHeaders: redactHeaders(entry.responseHeaders, this.redactSecrets),
      headersRedacted: this.redactSecrets,
      postData,
      postDataTruncated,
      responseBody,
      responseBodyBase64,
      responseBodyTruncated,
      responseBodyOriginalLength,
    };
  }

  async queryDom(params: {
    tabId: number;
    selector: string;
    mode?: "css" | "xpath";
    limit?: number;
    includeOuterHtml?: boolean;
    maxHtmlChars?: number;
  }): Promise<{ tabId: number; count: number; matches: DomNodeMatch[] }> {
    this.requireSession(params.tabId);
    await this.sendCdp(params.tabId, "DOM.enable");
    await this.sendCdp(params.tabId, "DOM.getDocument", { depth: 0 });

    const limit = params.limit ?? 20;
    const mode = params.mode ?? "css";
    const includeOuterHtml = Boolean(params.includeOuterHtml);
    const maxHtmlChars = params.maxHtmlChars ?? 1500;

    const finderFn = `(() => {
      const selector = ${JSON.stringify(params.selector)};
      const mode = ${JSON.stringify(mode)};
      const limit = ${limit};
      const results = [];

      if (mode === "xpath") {
        const snap = document.evaluate(selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
        for (let i = 0; i < snap.snapshotLength && results.length < limit; i++) {
          const n = snap.snapshotItem(i);
          if (n && n.nodeType === 1) {
            results.push({ el: n, inShadowDom: false });
          }
        }
      } else {
        const seen = new Set();
        const walk = (root, inShadow) => {
          if (results.length >= limit) return;
          try {
            const matched = root.querySelectorAll(selector);
            for (const el of matched) {
              if (!seen.has(el) && results.length < limit) {
                seen.add(el);
                results.push({ el, inShadowDom: inShadow });
              }
            }
          } catch (e) {
            throw e;
          }
          const all = root.querySelectorAll("*");
          for (const node of all) {
            if (node.shadowRoot && results.length < limit) {
              walk(node.shadowRoot, true);
            }
          }
        };
        walk(document, false);
      }

      globalThis.__byswiftDomMatches = results.map((r) => r.el);
      return results.map((item, index) => {
        const el = item.el;
        const rect = el.getBoundingClientRect();
        const attrs = {};
        for (const a of el.attributes || []) {
          attrs[a.name] = a.value.length > 160 ? a.value.slice(0, 160) + "..." : a.value;
        }
        const rawText = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
        return {
          index,
          tagName: el.tagName.toLowerCase(),
          id: el.id || undefined,
          className: typeof el.className === "string" && el.className ? el.className : undefined,
          attributes: attrs,
          textPreview: rawText.slice(0, 200),
          inShadowDom: item.inShadowDom,
          boundingBox: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          },
          outerHtml: ${includeOuterHtml ? "el.outerHTML" : "undefined"},
        };
      });
    })()`;

    const evalRes = await this.sendCdp<{
      result?: { value?: Array<Omit<DomNodeMatch, "nodeId" | "outerHtmlTruncated">> };
      exceptionDetails?: { exception?: { description?: string }; text?: string };
    }>(params.tabId, "Runtime.evaluate", {
      expression: finderFn,
      returnByValue: true,
    });

    if (evalRes.exceptionDetails) {
      throw new Error(
        evalRes.exceptionDetails.exception?.description ??
          evalRes.exceptionDetails.text ??
          "Invalid selector"
      );
    }

    const items = evalRes.result?.value ?? [];
    const matches: DomNodeMatch[] = [];

    for (const item of items) {
      let nodeId = 0;
      try {
        const handleRes = await this.sendCdp<{ result?: { objectId?: string } }>(
          params.tabId,
          "Runtime.evaluate",
          {
            expression: `globalThis.__byswiftDomMatches?.[${item.index}]`,
            returnByValue: false,
          }
        );
        const objectId = handleRes.result?.objectId;
        if (objectId) {
          const reqNode = await this.sendCdp<{ nodeId?: number }>(params.tabId, "DOM.requestNode", {
            objectId,
          });
          nodeId = reqNode.nodeId ?? 0;
          await this.sendCdp(params.tabId, "Runtime.releaseObject", { objectId }).catch(
            () => undefined
          );
        }
      } catch {
        nodeId = 0;
      }

      let outerHtml = item.outerHtml;
      let outerHtmlTruncated = false;
      if (typeof outerHtml === "string" && outerHtml.length > maxHtmlChars) {
        const t = truncateText(outerHtml, maxHtmlChars);
        outerHtml = t.value;
        outerHtmlTruncated = true;
      }

      matches.push({
        ...item,
        nodeId,
        outerHtml,
        outerHtmlTruncated: includeOuterHtml ? outerHtmlTruncated : undefined,
      });
    }

    await this.sendCdp(params.tabId, "Runtime.evaluate", {
      expression: "delete globalThis.__byswiftDomMatches",
      returnByValue: true,
    }).catch(() => undefined);

    return {
      tabId: params.tabId,
      count: matches.length,
      matches,
    };
  }

  async captureScreenshot(params: {
    tabId: number;
    format?: "png" | "jpeg" | "webp";
    quality?: number;
    fullPage?: boolean;
    selector?: string;
  }): Promise<{
    tabId: number;
    format: "png" | "jpeg" | "webp";
    mimeType: string;
    dataBase64: string;
    width?: number;
    height?: number;
    fullPage: boolean;
    selector?: string;
  }> {
    this.requireSession(params.tabId);
    const format = params.format ?? "png";
    const fullPage = Boolean(params.fullPage);

    const cdpParams: Record<string, unknown> = { format };
    if (format !== "png") {
      cdpParams.quality = params.quality ?? 85;
    }

    let width: number | undefined;
    let height: number | undefined;

    if (params.selector) {
      const rectRes = await this.sendCdp<{
        result?: {
          value?: { x: number; y: number; width: number; height: number } | null;
        };
      }>(params.tabId, "Runtime.evaluate", {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(params.selector)});
          if (!el) return null;
          el.scrollIntoView({ block: "center", inline: "center" });
          const r = el.getBoundingClientRect();
          return { x: r.x + window.scrollX, y: r.y + window.scrollY, width: r.width, height: r.height };
        })()`,
        returnByValue: true,
      });
      const box = rectRes.result?.value;
      if (!box || box.width <= 0 || box.height <= 0) {
        throw new Error(`Selector '${params.selector}' did not match a visible element.`);
      }
      width = Math.round(box.width);
      height = Math.round(box.height);
      cdpParams.clip = {
        x: Math.max(0, box.x),
        y: Math.max(0, box.y),
        width: Math.max(1, box.width),
        height: Math.max(1, box.height),
        scale: 1,
      };
      cdpParams.captureBeyondViewport = true;
    } else if (fullPage) {
      const metrics = await this.sendCdp<{
        contentSize?: { width: number; height: number };
      }>(params.tabId, "Page.getLayoutMetrics").catch(() => null);
      if (metrics?.contentSize) {
        width = Math.ceil(metrics.contentSize.width);
        height = Math.ceil(metrics.contentSize.height);
        cdpParams.clip = {
          x: 0,
          y: 0,
          width,
          height,
          scale: 1,
        };
      }
      cdpParams.captureBeyondViewport = true;
    }

    const shot = await this.sendCdp<{ data: string }>(
      params.tabId,
      "Page.captureScreenshot",
      cdpParams
    );

    return {
      tabId: params.tabId,
      format,
      mimeType: `image/${format}`,
      dataBase64: shot.data,
      width,
      height,
      fullPage,
      selector: params.selector,
    };
  }

  async sendRawCdp(params: {
    tabId: number;
    method: string;
    params?: Record<string, unknown>;
  }): Promise<unknown> {
    this.requireSession(params.tabId);
    return await this.sendCdp(params.tabId, params.method, params.params);
  }

  private wildcardToRegex(pattern: string): RegExp {
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${escaped}$`, "i");
  }

  private async syncFetchDomain(tabId: number, session: TabSession): Promise<void> {
    const activeRules = Array.from(session.mockRules.values()).filter((r) => r.enabled);
    if (activeRules.length === 0) {
      if (session.fetchEnabled) {
        await this.sendCdp(tabId, "Fetch.disable").catch(() => undefined);
        session.fetchEnabled = false;
      }
      return;
    }

    await this.sendCdp(tabId, "Fetch.enable", {
      patterns: activeRules.map((r) => ({
        urlPattern: r.urlPattern,
        requestStage: "Request",
      })),
    });
    session.fetchEnabled = true;
  }

  private async handleFetchPaused(
    tabId: number,
    session: TabSession,
    params: Record<string, unknown>
  ): Promise<void> {
    const pausedId = String(params.requestId ?? "");
    if (!pausedId) {
      return;
    }
    const req = (params.request ?? {}) as {
      url?: string;
      method?: string;
      headers?: Record<string, string>;
    };
    const url = req.url ?? "";
    const reqMethod = (req.method ?? "GET").toUpperCase();

    const matched = Array.from(session.mockRules.values()).find((rule) => {
      if (!rule.enabled) {
        return false;
      }
      if (rule.method && rule.method.toUpperCase() !== reqMethod) {
        return false;
      }
      return this.wildcardToRegex(rule.urlPattern).test(url);
    });

    try {
      if (!matched) {
        await this.sendCdp(tabId, "Fetch.continueRequest", { requestId: pausedId });
        return;
      }

      matched.hitCount++;
      if (matched.action === "block") {
        await this.sendCdp(tabId, "Fetch.failRequest", {
          requestId: pausedId,
          errorReason: "BlockedByClient",
        });
        return;
      }

      if (matched.action === "mock") {
        const bytes = new TextEncoder().encode(matched.body ?? "");
        let binary = "";
        for (const b of bytes) {
          binary += String.fromCharCode(b);
        }
        const bodyBase64 = btoa(binary);
        const responseHeaders = Object.entries(
          matched.headers ?? { "Content-Type": "application/json; charset=utf-8" }
        ).map(([name, value]) => ({ name, value }));

        await this.sendCdp(tabId, "Fetch.fulfillRequest", {
          requestId: pausedId,
          responseCode: matched.status ?? 200,
          responseHeaders,
          body: bodyBase64,
        });
        return;
      }

      // modifyHeaders
      const merged = { ...(req.headers ?? {}), ...(matched.headers ?? {}) };
      const headers = Object.entries(merged).map(([name, value]) => ({ name, value }));
      await this.sendCdp(tabId, "Fetch.continueRequest", {
        requestId: pausedId,
        headers,
      });
    } catch {
      await this.sendCdp(tabId, "Fetch.continueRequest", { requestId: pausedId }).catch(
        () => undefined
      );
    }
  }

  async setNetworkMock(params: {
    tabId: number;
    id?: string;
    urlPattern: string;
    method?: string;
    action: "mock" | "block" | "modifyHeaders";
    status?: number;
    headers?: Record<string, string>;
    body?: string;
    enabled?: boolean;
  }): Promise<{ rule: NetworkMockRule; activeCount: number }> {
    const session = this.requireSession(params.tabId);
    const id = params.id?.trim() || `mock_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const existing = session.mockRules.get(id);

    const rule: NetworkMockRule = {
      id,
      tabId: params.tabId,
      urlPattern: params.urlPattern,
      method: params.method?.toUpperCase(),
      action: params.action,
      status: params.status ?? 200,
      headers: params.headers,
      body: params.body,
      enabled: params.enabled ?? true,
      hitCount: existing?.hitCount ?? 0,
    };

    session.mockRules.set(id, rule);
    await this.syncFetchDomain(params.tabId, session);
    this.onSessionsChanged?.();
    return {
      rule,
      activeCount: Array.from(session.mockRules.values()).filter((r) => r.enabled).length,
    };
  }

  async manageNetworkMock(params: {
    tabId: number;
    action: "list" | "toggle" | "delete" | "clear";
    id?: string;
    enabled?: boolean;
  }): Promise<{ tabId: number; rules: NetworkMockRule[] }> {
    const session = this.requireSession(params.tabId);

    if (params.action === "clear") {
      session.mockRules.clear();
      await this.syncFetchDomain(params.tabId, session);
      this.onSessionsChanged?.();
    } else if (params.action === "delete") {
      if (!params.id) {
        throw new Error("Provide rule id for action='delete'.");
      }
      session.mockRules.delete(params.id);
      await this.syncFetchDomain(params.tabId, session);
      this.onSessionsChanged?.();
    } else if (params.action === "toggle") {
      if (!params.id) {
        throw new Error("Provide rule id for action='toggle'.");
      }
      const rule = session.mockRules.get(params.id);
      if (!rule) {
        throw new Error(`Mock rule '${params.id}' not found on tab ${params.tabId}.`);
      }
      rule.enabled = typeof params.enabled === "boolean" ? params.enabled : !rule.enabled;
      await this.syncFetchDomain(params.tabId, session);
      this.onSessionsChanged?.();
    }

    return {
      tabId: params.tabId,
      rules: Array.from(session.mockRules.values()),
    };
  }

  async interactPage(params: {
    tabId: number;
    action: "click" | "type" | "key" | "hover" | "scroll";
    selector?: string;
    x?: number;
    y?: number;
    text?: string;
    key?: string;
    deltaY?: number;
    clearFirst?: boolean;
  }): Promise<{ tabId: number; action: string; x?: number; y?: number }> {
    this.requireSession(params.tabId);

    let x = params.x;
    let y = params.y;

    if (params.selector) {
      const boxRes = await this.sendCdp<{
        result?: { value?: { x: number; y: number } | null };
      }>(params.tabId, "Runtime.evaluate", {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(params.selector)});
          if (!el) return null;
          el.scrollIntoView({ block: 'center', inline: 'center' });
          if (${params.action === "type" ? "true" : "false"} && typeof el.focus === 'function') {
            el.focus();
            if (${params.clearFirst ? "true" : "false"} && 'value' in el) {
              el.value = '';
              el.dispatchEvent(new Event('input', { bubbles: true }));
            }
          }
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`,
        returnByValue: true,
      });
      const pt = boxRes.result?.value;
      if (!pt) {
        throw new Error(`Selector '${params.selector}' not found on tab ${params.tabId}.`);
      }
      x = pt.x;
      y = pt.y;
    }

    if (params.action === "click" || params.action === "hover") {
      if (typeof x !== "number" || typeof y !== "number") {
        throw new Error(`Action '${params.action}' requires selector or explicit x/y coordinates.`);
      }
      await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x,
        y,
      });
      if (params.action === "click") {
        await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      }
      return { tabId: params.tabId, action: params.action, x, y };
    }

    if (params.action === "type") {
      if (typeof x === "number" && typeof y === "number") {
        await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
          type: "mousePressed",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
        await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      }
      if (!params.text) {
        throw new Error("Action 'type' requires 'text'.");
      }
      await this.sendCdp(params.tabId, "Input.insertText", { text: params.text });
      return { tabId: params.tabId, action: "type", x, y };
    }

    if (params.action === "key") {
      if (!params.key) {
        throw new Error("Action 'key' requires 'key' (e.g. 'Enter', 'Escape', 'Tab').");
      }
      await this.sendCdp(params.tabId, "Input.dispatchKeyEvent", {
        type: "keyDown",
        key: params.key,
      });
      await this.sendCdp(params.tabId, "Input.dispatchKeyEvent", {
        type: "keyUp",
        key: params.key,
      });
      return { tabId: params.tabId, action: "key" };
    }

    // scroll
    const sx = x ?? 300;
    const sy = y ?? 300;
    await this.sendCdp(params.tabId, "Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: sx,
      y: sy,
      deltaX: 0,
      deltaY: params.deltaY ?? 400,
    });
    return { tabId: params.tabId, action: "scroll", x: sx, y: sy };
  }

  async manageStorage(params: {
    tabId: number;
    store: "localStorage" | "sessionStorage" | "cookies";
    action: "list" | "get" | "set" | "delete" | "clear";
    key?: string;
    value?: string;
    url?: string;
  }): Promise<unknown> {
    this.requireSession(params.tabId);
    const tab = await chrome.tabs.get(params.tabId);
    const targetUrl = params.url ?? tab.url ?? "";

    if (params.store === "cookies") {
      if (!targetUrl || isProtectedUrl(targetUrl)) {
        throw new Error("Cannot access cookies for protected or empty URL.");
      }
      if (params.action === "list") {
        const cookies = await chrome.cookies.getAll({ url: targetUrl });
        return {
          tabId: params.tabId,
          store: "cookies",
          url: targetUrl,
          count: cookies.length,
          cookies: cookies.map((c) => ({
            name: c.name,
            value: this.redactSecrets ? "[REDACTED by bySwift policy]" : c.value,
            domain: c.domain,
            path: c.path,
            httpOnly: c.httpOnly,
            secure: c.secure,
            sameSite: c.sameSite,
          })),
          redacted: this.redactSecrets,
        };
      }
      if (params.action === "get") {
        if (!params.key) throw new Error("Provide cookie name in 'key'.");
        const cookie = await chrome.cookies.get({ url: targetUrl, name: params.key });
        return {
          tabId: params.tabId,
          store: "cookies",
          cookie: cookie
            ? {
                ...cookie,
                value: this.redactSecrets ? "[REDACTED by bySwift policy]" : cookie.value,
              }
            : null,
        };
      }
      if (params.action === "set") {
        if (!params.key || params.value === undefined) {
          throw new Error("Provide both 'key' and 'value' to set a cookie.");
        }
        const setRes = await chrome.cookies.set({
          url: targetUrl,
          name: params.key,
          value: params.value,
        });
        return { tabId: params.tabId, store: "cookies", set: Boolean(setRes) };
      }
      if (params.action === "delete") {
        if (!params.key) throw new Error("Provide cookie name in 'key'.");
        await chrome.cookies.remove({ url: targetUrl, name: params.key });
        return { tabId: params.tabId, store: "cookies", deleted: params.key };
      }
      // clear
      const all = await chrome.cookies.getAll({ url: targetUrl });
      for (const c of all) {
        await chrome.cookies.remove({ url: targetUrl, name: c.name });
      }
      return { tabId: params.tabId, store: "cookies", clearedCount: all.length };
    }

    const storageProp = params.store === "localStorage" ? "localStorage" : "sessionStorage";
    const evalRes = await this.sendCdp<{
      result?: { value?: unknown };
      exceptionDetails?: { text?: string };
    }>(params.tabId, "Runtime.evaluate", {
      expression: `(() => {
        const s = window[${JSON.stringify(storageProp)}];
        const act = ${JSON.stringify(params.action)};
        const k = ${JSON.stringify(params.key ?? null)};
        const v = ${JSON.stringify(params.value ?? null)};
        if (act === 'list') {
          const items = {};
          for (let i = 0; i < s.length; i++) {
            const key = s.key(i);
            if (key !== null) items[key] = s.getItem(key);
          }
          return { count: s.length, items };
        }
        if (act === 'get') return { key: k, value: k ? s.getItem(k) : null };
        if (act === 'set') { if (k !== null && v !== null) s.setItem(k, v); return { ok: true, key: k }; }
        if (act === 'delete') { if (k !== null) s.removeItem(k); return { deleted: k }; }
        if (act === 'clear') { s.clear(); return { cleared: true }; }
        return null;
      })()`,
      returnByValue: true,
    });

    if (evalRes.exceptionDetails) {
      throw new Error(evalRes.exceptionDetails.text ?? "Storage operation failed");
    }
    return {
      tabId: params.tabId,
      store: params.store,
      ...(evalRes.result?.value && typeof evalRes.result.value === "object"
        ? (evalRes.result.value as Record<string, unknown>)
        : { result: evalRes.result?.value }),
    };
  }

  private async ensureDebuggerEnabled(tabId: number, session: TabSession): Promise<void> {
    if (!session.domains.has("debugger")) {
      await this.sendCdp(tabId, "Debugger.enable");
      session.domains.add("debugger");
      // Allow immediate scriptParsed events to settle
      await new Promise((r) => setTimeout(r, 80));
    }
  }

  private formatMinifiedJs(source: string): string {
    const lineCount = source.split("\n").length;
    if (lineCount > 5 || source.length < 250) {
      return source;
    }
    return source
      .replace(/;/g, ";\n")
      .replace(/\{/g, " {\n")
      .replace(/\}/g, "\n}\n");
  }

  async listSources(params: {
    tabId: number;
    urlRegex?: string;
    limit?: number;
  }): Promise<{ tabId: number; totalParsed: number; scripts: ScriptSourceInfo[] }> {
    const session = this.requireSession(params.tabId);
    await this.ensureDebuggerEnabled(params.tabId, session);
    const regex = params.urlRegex ? new RegExp(params.urlRegex, "i") : null;
    const all = Array.from(session.scriptsById.values()).filter((s) => {
      if (!s.url && !params.urlRegex) return true;
      return regex ? regex.test(s.url) : true;
    });
    const limit = params.limit ?? 100;
    return {
      tabId: params.tabId,
      totalParsed: session.scriptsById.size,
      scripts: all.slice(0, limit),
    };
  }

  async searchSources(params: {
    tabId: number;
    query: string;
    isRegex?: boolean;
    caseSensitive?: boolean;
    urlRegex?: string;
    maxMatches?: number;
  }): Promise<{
    tabId: number;
    query: string;
    matches: Array<{ scriptId: string; url: string; lineNumber: number; lineContent: string }>;
  }> {
    const session = this.requireSession(params.tabId);
    await this.ensureDebuggerEnabled(params.tabId, session);
    const urlFilter = params.urlRegex ? new RegExp(params.urlRegex, "i") : null;
    const maxMatches = params.maxMatches ?? 40;
    const matches: Array<{
      scriptId: string;
      url: string;
      lineNumber: number;
      lineContent: string;
    }> = [];

    for (const script of session.scriptsById.values()) {
      if (matches.length >= maxMatches) break;
      if (urlFilter && !urlFilter.test(script.url)) continue;
      if (!script.url && script.endLine === 0 && (script.length ?? 0) < 30) continue;

      const res = await this.sendCdp<{
        result?: Array<{ lineNumber?: number; lineContent?: string }>;
      }>(params.tabId, "Debugger.searchInContent", {
        scriptId: script.scriptId,
        query: params.query,
        caseSensitive: Boolean(params.caseSensitive),
        isRegex: Boolean(params.isRegex),
      }).catch(() => null);

      for (const m of res?.result ?? []) {
        if (matches.length >= maxMatches) break;
        const snippet = truncateText(String(m.lineContent ?? ""), 300).value;
        matches.push({
          scriptId: script.scriptId,
          url: script.url || "<inline>",
          lineNumber: (m.lineNumber ?? 0) + 1,
          lineContent: snippet,
        });
      }
    }

    return {
      tabId: params.tabId,
      query: params.query,
      matches,
    };
  }

  async readSource(params: {
    tabId: number;
    scriptId: string;
    startLine?: number;
    endLine?: number;
    maxChars?: number;
    prettyPrintMinified?: boolean;
  }): Promise<{
    tabId: number;
    scriptId: string;
    url: string;
    totalLines: number;
    startLine: number;
    endLine: number;
    content: string;
    truncated: boolean;
  }> {
    const session = this.requireSession(params.tabId);
    await this.ensureDebuggerEnabled(params.tabId, session);
    const meta = session.scriptsById.get(params.scriptId);
    const res = await this.sendCdp<{ scriptSource?: string }>(
      params.tabId,
      "Debugger.getScriptSource",
      { scriptId: params.scriptId }
    );
    let source = res.scriptSource ?? "";
    if (params.prettyPrintMinified !== false) {
      source = this.formatMinifiedJs(source);
    }
    const lines = source.split("\n");
    const startLine = Math.max(1, params.startLine ?? 1);
    const endLine = Math.min(lines.length, params.endLine ?? startLine + 149);
    const slice = lines.slice(startLine - 1, endLine).join("\n");
    const trunc = truncateText(slice, params.maxChars ?? 15000);

    return {
      tabId: params.tabId,
      scriptId: params.scriptId,
      url: meta?.url || "<inline>",
      totalLines: lines.length,
      startLine,
      endLine,
      content: trunc.value,
      truncated: trunc.truncated,
    };
  }

  async manageBreakpoint(params: {
    tabId: number;
    action: "set_line" | "set_xhr" | "remove" | "list";
    url?: string;
    urlRegex?: string;
    lineNumber?: number;
    columnNumber?: number;
    condition?: string;
    urlSubstring?: string;
    breakpointId?: string;
  }): Promise<{ tabId: number; breakpoints: BreakpointInfo[]; created?: BreakpointInfo }> {
    const session = this.requireSession(params.tabId);
    await this.ensureDebuggerEnabled(params.tabId, session);

    if (params.action === "set_line") {
      if (!params.url && !params.urlRegex) {
        throw new Error("set_line requires 'url' or 'urlRegex'.");
      }
      if (typeof params.lineNumber !== "number") {
        throw new Error("set_line requires 1-based 'lineNumber'.");
      }
      const res = await this.sendCdp<{ breakpointId: string }>(
        params.tabId,
        "Debugger.setBreakpointByUrl",
        {
          lineNumber: params.lineNumber - 1,
          columnNumber: params.columnNumber ?? 0,
          ...(params.url ? { url: params.url } : { urlRegex: params.urlRegex }),
          ...(params.condition ? { condition: params.condition } : {}),
        }
      );
      const bp: BreakpointInfo = {
        breakpointId: res.breakpointId,
        type: "line",
        url: params.url ?? params.urlRegex,
        lineNumber: params.lineNumber,
        columnNumber: params.columnNumber,
        condition: params.condition,
      };
      session.breakpoints.set(res.breakpointId, bp);
      return { tabId: params.tabId, breakpoints: Array.from(session.breakpoints.values()), created: bp };
    }

    if (params.action === "set_xhr") {
      if (!params.urlSubstring) {
        throw new Error("set_xhr requires 'urlSubstring'.");
      }
      await this.sendCdp(params.tabId, "DOMDebugger.setXHRBreakpoint", {
        url: params.urlSubstring,
      });
      const bpId = `xhr:${params.urlSubstring}`;
      const bp: BreakpointInfo = {
        breakpointId: bpId,
        type: "xhr",
        urlSubstring: params.urlSubstring,
      };
      session.breakpoints.set(bpId, bp);
      return { tabId: params.tabId, breakpoints: Array.from(session.breakpoints.values()), created: bp };
    }

    if (params.action === "remove") {
      if (!params.breakpointId) {
        throw new Error("remove requires 'breakpointId'.");
      }
      const existing = session.breakpoints.get(params.breakpointId);
      if (existing?.type === "xhr" && existing.urlSubstring) {
        await this.sendCdp(params.tabId, "DOMDebugger.removeXHRBreakpoint", {
          url: existing.urlSubstring,
        }).catch(() => undefined);
      } else {
        await this.sendCdp(params.tabId, "Debugger.removeBreakpoint", {
          breakpointId: params.breakpointId,
        }).catch(() => undefined);
      }
      session.breakpoints.delete(params.breakpointId);
    }

    return { tabId: params.tabId, breakpoints: Array.from(session.breakpoints.values()) };
  }

  async controlDebugger(params: {
    tabId: number;
    action: "pause" | "resume" | "stepOver" | "stepInto" | "stepOut" | "setPauseOnExceptions";
    state?: "none" | "uncaught" | "all";
  }): Promise<{ tabId: number; action: string; paused: boolean; reason?: string }> {
    const session = this.requireSession(params.tabId);
    await this.ensureDebuggerEnabled(params.tabId, session);

    if (params.action === "pause") {
      await this.sendCdp(params.tabId, "Debugger.pause");
    } else if (params.action === "resume") {
      await this.sendCdp(params.tabId, "Debugger.resume");
    } else if (params.action === "stepOver") {
      await this.sendCdp(params.tabId, "Debugger.stepOver");
    } else if (params.action === "stepInto") {
      await this.sendCdp(params.tabId, "Debugger.stepInto");
    } else if (params.action === "stepOut") {
      await this.sendCdp(params.tabId, "Debugger.stepOut");
    } else {
      await this.sendCdp(params.tabId, "Debugger.setPauseOnExceptions", {
        state: params.state ?? "uncaught",
      });
    }

    await new Promise((r) => setTimeout(r, 120));
    return {
      tabId: params.tabId,
      action: params.action,
      paused: session.pausedCallFrames.length > 0,
      reason: session.pausedReason,
    };
  }

  async inspectPausedFrame(params: {
    tabId: number;
    callFrameIndex?: number;
    expression?: string;
    includeScopes?: boolean;
  }): Promise<unknown> {
    const session = this.requireSession(params.tabId);
    if (session.pausedCallFrames.length === 0) {
      throw new Error("Debugger is not currently paused on this tab.");
    }
    const idx = params.callFrameIndex ?? 0;
    const frame = session.pausedCallFrames[idx];
    if (!frame) {
      throw new Error(`Call frame index ${idx} out of range (${session.pausedCallFrames.length} frames).`);
    }

    const callStack = session.pausedCallFrames.slice(0, 12).map((f, i) => {
      const loc = (f.location ?? {}) as { lineNumber?: number; columnNumber?: number };
      return {
        index: i,
        functionName: (f.functionName as string) || "(anonymous)",
        url: (f.url as string) || "<eval>",
        line: typeof loc.lineNumber === "number" ? loc.lineNumber + 1 : 0,
        column: typeof loc.columnNumber === "number" ? loc.columnNumber : 0,
      };
    });

    const scopes: Array<{ type: string; variables: Record<string, unknown> }> = [];
    if (params.includeScopes !== false && Array.isArray(frame.scopeChain)) {
      for (const sc of (frame.scopeChain as Array<Record<string, unknown>>).slice(0, 4)) {
        const scType = String(sc.type ?? "unknown");
        if (scType === "global") continue;
        const obj = sc.object as { objectId?: string } | undefined;
        if (!obj?.objectId) continue;
        const props = await this.sendCdp<{
          result?: Array<{ name: string; value?: { value?: unknown; description?: string; type?: string } }>;
        }>(params.tabId, "Runtime.getProperties", {
          objectId: obj.objectId,
          ownProperties: true,
        }).catch(() => null);
        const vars: Record<string, unknown> = {};
        for (const p of (props?.result ?? []).slice(0, 25)) {
          vars[p.name] =
            p.value && "value" in p.value
              ? p.value.value
              : p.value?.description ?? `[${p.value?.type ?? "object"}]`;
        }
        scopes.push({ type: scType, variables: vars });
      }
    }

    let evalResult: unknown;
    if (params.expression) {
      const callFrameId = String(frame.callFrameId ?? "");
      const ev = await this.sendCdp<{
        result?: { value?: unknown; description?: string };
        exceptionDetails?: { text?: string };
      }>(params.tabId, "Debugger.evaluateOnCallFrame", {
        callFrameId,
        expression: params.expression,
        returnByValue: true,
      });
      evalResult = ev.exceptionDetails
        ? { error: ev.exceptionDetails.text }
        : ev.result && "value" in ev.result
          ? ev.result.value
          : ev.result?.description;
    }

    return {
      tabId: params.tabId,
      pausedReason: session.pausedReason,
      callStack,
      scopes,
      ...(params.expression ? { evalResult } : {}),
    };
  }

  listWebSocketFrames(params: {
    tabId: number;
    urlRegex?: string;
    direction?: "all" | "sent" | "received";
    limit?: number;
  }): { tabId: number; totalBuffered: number; frames: WebSocketFrameEntry[] } {
    const session = this.requireSession(params.tabId);
    const regex = params.urlRegex ? new RegExp(params.urlRegex, "i") : null;
    const all = session.wsFrames.toArray();
    const filtered = all.filter((f) => {
      if (regex && !regex.test(f.url)) return false;
      if (params.direction && params.direction !== "all" && f.direction !== params.direction) {
        return false;
      }
      return true;
    });
    return {
      tabId: params.tabId,
      totalBuffered: all.length,
      frames: filtered.slice(-(params.limit ?? 50)),
    };
  }

  async replayNetworkRequest(params: {
    tabId: number;
    requestId?: string;
    url?: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    credentials?: "include" | "same-origin" | "omit";
    maxBodyChars?: number;
  }): Promise<unknown> {
    const session = this.requireSession(params.tabId);
    const orig = params.requestId ? session.networkById.get(params.requestId) : undefined;
    if (params.requestId && !orig) {
      throw new Error(`Request '${params.requestId}' not found in tab ${params.tabId} buffer.`);
    }

    const targetUrl = params.url ?? orig?.url;
    if (!targetUrl) {
      throw new Error("Provide either 'requestId' or 'url' to replay.");
    }
    const method = (params.method ?? orig?.method ?? "GET").toUpperCase();
    const mergedHeaders: Record<string, string> = {};
    if (orig?.requestHeaders) {
      for (const [k, v] of Object.entries(orig.requestHeaders)) {
        const lower = k.toLowerCase();
        if (lower === "host" || lower === "content-length" || lower === "cookie") continue;
        mergedHeaders[k] = v;
      }
    }
    if (params.headers) {
      Object.assign(mergedHeaders, params.headers);
    }

    const bodyToSend = params.body !== undefined ? params.body : orig?.postData;
    const credentials = params.credentials ?? "include";
    const maxBodyChars = params.maxBodyChars ?? 12000;

    const evalRes = await this.sendCdp<{
      result?: {
        value?: {
          ok: boolean;
          status: number;
          statusText: string;
          url: string;
          headers: Record<string, string>;
          body: string;
          durationMs: number;
        };
      };
      exceptionDetails?: { exception?: { description?: string }; text?: string };
    }>(params.tabId, "Runtime.evaluate", {
      expression: `(async () => {
        const t0 = performance.now();
        const opts = {
          method: ${JSON.stringify(method)},
          headers: ${JSON.stringify(mergedHeaders)},
          credentials: ${JSON.stringify(credentials)},
        };
        if (${JSON.stringify(bodyToSend !== undefined && method !== "GET" && method !== "HEAD")}) {
          opts.body = ${JSON.stringify(bodyToSend ?? "")};
        }
        const res = await fetch(${JSON.stringify(targetUrl)}, opts);
        const text = await res.text();
        const resHeaders = {};
        res.headers.forEach((v, k) => { resHeaders[k] = v; });
        return {
          ok: res.ok,
          status: res.status,
          statusText: res.statusText,
          url: res.url,
          headers: resHeaders,
          body: text,
          durationMs: Math.round(performance.now() - t0),
        };
      })()`,
      awaitPromise: true,
      returnByValue: true,
    });

    if (evalRes.exceptionDetails) {
      throw new Error(
        evalRes.exceptionDetails.exception?.description ??
          evalRes.exceptionDetails.text ??
          "Replay fetch failed"
      );
    }

    const data = evalRes.result?.value;
    if (!data) {
      throw new Error("Empty replay result");
    }
    const trunc = truncateText(data.body ?? "", maxBodyChars);
    return {
      tabId: params.tabId,
      method,
      url: data.url,
      status: data.status,
      statusText: data.statusText,
      ok: data.ok,
      durationMs: data.durationMs,
      headers: redactHeaders(data.headers ?? {}, this.redactSecrets),
      body: trunc.value,
      bodyTruncated: trunc.truncated,
      bodyOriginalLength: trunc.originalLength,
    };
  }

  async runSecurityAudit(params: {
    tabId: number;
    includeSecretsScan?: boolean;
    includeSourceMaps?: boolean;
    includeJwtDecode?: boolean;
  }): Promise<SecurityAuditReport> {
    const session = this.requireSession(params.tabId);
    const tab = await chrome.tabs.get(params.tabId);
    const tabUrl = tab.url ?? "";
    if (!tabUrl || isProtectedUrl(tabUrl)) {
      throw new Error("Cannot audit protected or empty URL.");
    }

    if (params.includeSourceMaps !== false) {
      await this.ensureDebuggerEnabled(params.tabId, session);
    }

    const allRequests = session.networkOrder
      .toArray()
      .map((id) => session.networkById.get(id))
      .filter((e): e is StoredNetworkEntry => Boolean(e));

    const docEntry =
      allRequests
        .slice()
        .reverse()
        .find((e) => e.resourceType === "Document" && e.url.startsWith("http")) ??
      allRequests.find((e) => e.url === tabUrl);

    const findings: SecurityFinding[] = [];
    let headersAudited = false;
    if (docEntry && Object.keys(docEntry.responseHeaders).length > 0) {
      headersAudited = true;
      findings.push(...auditHeadersAndCsp(docEntry.url, docEntry.responseHeaders));
    } else {
      // Fallback: read same-origin headers via fetch HEAD/GET inside page if buffer was attached post-load
      const headRes = await this.sendCdp<{
        result?: { value?: Record<string, string> | null };
      }>(params.tabId, "Runtime.evaluate", {
        expression: `(async () => {
          try {
            const r = await fetch(location.href, { method: 'GET', credentials: 'same-origin' });
            const h = {};
            r.headers.forEach((v, k) => { h[k] = v; });
            return h;
          } catch { return null; }
        })()`,
        awaitPromise: true,
        returnByValue: true,
      }).catch(() => null);
      const fetchedHeaders = headRes?.result?.value;
      if (fetchedHeaders && Object.keys(fetchedHeaders).length > 0) {
        headersAudited = true;
        findings.push(...auditHeadersAndCsp(tabUrl, fetchedHeaders));
      }
    }

    findings.push(
      ...auditCorsEntries(
        allRequests.map((e) => ({
          url: e.url,
          requestHeaders: e.requestHeaders,
          responseHeaders: e.responseHeaders,
        }))
      )
    );

    const cookies = await chrome.cookies.getAll({ url: tabUrl }).catch(() => []);
    findings.push(
      ...auditCookies(
        tabUrl,
        cookies.map((c) => ({
          name: c.name,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
          domain: c.domain,
        }))
      )
    );

    const scripts = Array.from(session.scriptsById.values());
    const sourceMapsFound: string[] = [];
    if (params.includeSourceMaps !== false) {
      for (const s of scripts) {
        if (s.sourceMapUrl && !s.sourceMapUrl.startsWith("data:")) {
          sourceMapsFound.push(`${s.url || "<inline>"} -> ${s.sourceMapUrl}`);
        }
      }
      if (sourceMapsFound.length > 0) {
        findings.push({
          severity: "low",
          category: "sourcemaps",
          title: `${sourceMapsFound.length} JavaScript source map reference(s) exposed`,
          detail: "Production scripts advertise sourceMappingURL paths.",
          evidence: sourceMapsFound.slice(0, 3).join("; "),
          remediation: "Restrict .map files from public production CDNs unless intentionally open source.",
        });
      }
    }

    const blobs: SecretScanBlob[] = [];
    if (params.includeSecretsScan !== false || params.includeJwtDecode !== false) {
      const storageDump = await this.sendCdp<{
        result?: { value?: { ls: string; ss: string; inline: string } };
      }>(params.tabId, "Runtime.evaluate", {
        expression: `(() => {
          const dump = (st) => {
            const out = [];
            for (let i = 0; i < st.length; i++) {
              const k = st.key(i);
              if (k) out.push(k + '=' + String(st.getItem(k)).slice(0, 2000));
            }
            return out.join('\\n');
          };
          const inline = Array.from(document.scripts)
            .filter(s => !s.src)
            .map(s => (s.textContent || '').slice(0, 8000))
            .join('\\n');
          return { ls: dump(localStorage), ss: dump(sessionStorage), inline };
        })()`,
        returnByValue: true,
      }).catch(() => null);

      if (storageDump?.result?.value) {
        blobs.push({ source: "localStorage", content: storageDump.result.value.ls });
        blobs.push({ source: "sessionStorage", content: storageDump.result.value.ss });
        blobs.push({ source: "inline <script>", content: storageDump.result.value.inline });
      }

      for (const s of scripts.filter((sc) => sc.url.startsWith("http")).slice(0, 12)) {
        const src = await this.sendCdp<{ scriptSource?: string }>(
          params.tabId,
          "Debugger.getScriptSource",
          { scriptId: s.scriptId }
        ).catch(() => null);
        if (src?.scriptSource) {
          blobs.push({ source: s.url, content: src.scriptSource.slice(0, 120000) });
        }
      }
    }

    if (params.includeSecretsScan !== false) {
      findings.push(...scanClientSecrets(blobs));
    }

    let jwtsDecoded: SecurityAuditReport["jwtsDecoded"] = [];
    if (params.includeJwtDecode !== false) {
      const jwtBlobs: SecretScanBlob[] = [
        ...blobs,
        ...cookies.map((c) => ({ source: `cookie:${c.name}`, content: c.value })),
      ];
      const jwtRes = decodeJwtsPassive(jwtBlobs);
      jwtsDecoded = jwtRes.jwts;
      findings.push(...jwtRes.findings);
    }

    return buildSecurityAuditReport({
      tabId: params.tabId,
      url: tabUrl,
      findings,
      sourceMapsFound: sourceMapsFound.slice(0, 25),
      scripts,
      jwtsDecoded,
      cookiesAudited: cookies.length,
      headersAudited,
    });
  }

  async mapApiSurface(params: {
    tabId: number;
    scanLoadedScripts?: boolean;
    maxEndpoints?: number;
  }): Promise<{
    tabId: number;
    observedRequests: Array<{ method: string; url: string; resourceType: string; status?: number }>;
    scriptEndpoints: Array<{ endpoint: string; source: string }>;
  }> {
    const session = this.requireSession(params.tabId);
    const maxEndpoints = params.maxEndpoints ?? 150;

    const observedMap = new Map<
      string,
      { method: string; url: string; resourceType: string; status?: number }
    >();
    for (const id of session.networkOrder.toArray()) {
      const entry = session.networkById.get(id);
      if (!entry) continue;
      if (
        entry.resourceType === "XHR" ||
        entry.resourceType === "Fetch" ||
        /\/api\/|graphql/i.test(entry.url)
      ) {
        const key = `${entry.method} ${entry.url.split("?")[0]}`;
        if (!observedMap.has(key)) {
          observedMap.set(key, {
            method: entry.method,
            url: entry.url,
            resourceType: entry.resourceType,
            status: entry.status,
          });
        }
      }
    }

    const scriptEndpointsMap = new Map<string, { endpoint: string; source: string }>();
    if (params.scanLoadedScripts !== false) {
      await this.ensureDebuggerEnabled(params.tabId, session);
      for (const s of Array.from(session.scriptsById.values())
        .filter((sc) => sc.url.startsWith("http"))
        .slice(0, 15)) {
        const src = await this.sendCdp<{ scriptSource?: string }>(
          params.tabId,
          "Debugger.getScriptSource",
          { scriptId: s.scriptId }
        ).catch(() => null);
        if (!src?.scriptSource) continue;
        for (const ep of extractEndpointsFromJs(src.scriptSource.slice(0, 150000), s.url)) {
          if (!scriptEndpointsMap.has(ep.endpoint) && scriptEndpointsMap.size < maxEndpoints) {
            scriptEndpointsMap.set(ep.endpoint, ep);
          }
        }
      }
    }

    return {
      tabId: params.tabId,
      observedRequests: Array.from(observedMap.values()).slice(0, maxEndpoints),
      scriptEndpoints: Array.from(scriptEndpointsMap.values()).slice(0, maxEndpoints),
    };
  }
}
