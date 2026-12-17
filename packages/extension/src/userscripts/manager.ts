import type {
  UserScriptEngineMode,
  UserScriptLogEntry,
  UserScriptRecord,
  UserScriptRevision,
  UserScriptRunAt,
  UserScriptWorld,
} from "@byswift/devtools-protocol";
import { isProtectedUrl, isUserScriptsAvailable } from "../background/policy.js";
import { RingBuffer } from "../background/ring-buffer.js";
import { matchesScriptUrl, parseTampermonkeyHeader } from "./parser.js";

const SCRIPTS_STORAGE_KEY = "byswift_userscripts_v1";
const MAX_REVISIONS = 10;

interface ChromeUserScriptsApi {
  register(scripts: Array<Record<string, unknown>>): Promise<void>;
  unregister(filter?: { ids?: string[] }): Promise<void>;
  configureWorld?(props: { csp?: string; messaging?: boolean }): Promise<void>;
}

function getUserScriptsApi(): ChromeUserScriptsApi | undefined {
  if (!isUserScriptsAvailable()) {
    return undefined;
  }
  return (chrome as unknown as { userScripts?: ChromeUserScriptsApi }).userScripts;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || `script-${Date.now().toString(36)}`;
}

// Executed inside page MAIN world via chrome.scripting.executeScript (100% static & CSP-immune)
function runDeclarativeShieldInPage(
  scriptId: string,
  scriptName: string,
  removeSelectors: string[],
  unlockScroll: boolean
): { removed: number } {
  const win = window as unknown as {
    __byswiftShields?: Record<string, { clean: () => number }>;
  };
  win.__byswiftShields = win.__byswiftShields || {};

  const clean = (): number => {
    let removed = 0;
    for (const sel of removeSelectors) {
      if (!sel) continue;
      try {
        document.querySelectorAll(sel).forEach((el) => {
          el.remove();
          removed++;
        });
      } catch {
        // Ignore invalid selector
      }
    }
    if (unlockScroll) {
      if (document.documentElement && document.documentElement.style.overflow === "hidden") {
        document.documentElement.style.overflow = "";
      }
      if (document.body && document.body.style.overflow === "hidden") {
        document.body.style.overflow = "";
      }
    }
    return removed;
  };

  if (win.__byswiftShields[scriptId]) {
    return { removed: win.__byswiftShields[scriptId]!.clean() };
  }

  const removed = clean();
  const observer = new MutationObserver(() => {
    clean();
  });

  const attachObserver = () => {
    clean();
    if (document.documentElement) {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["style", "class"],
      });
    }
  };

  if (document.documentElement) {
    attachObserver();
  } else {
    document.addEventListener("DOMContentLoaded", attachObserver, { once: true });
  }
  window.addEventListener("DOMContentLoaded", clean, { once: true });
  window.addEventListener("load", clean, { once: true });

  win.__byswiftShields[scriptId] = { clean };
  console.log(`[bySwift Studio] '${scriptName}' active on ${location.href}`);
  return { removed };
}

// Fallback MAIN-world JS injector when Chrome "Allow User Scripts" toggle is off
function runFallbackUserCodeInPage(scriptId: string, scriptName: string, rawCode: string): string | null {
  const win = window as unknown as { __byswiftFallbackRun?: Record<string, boolean> };
  win.__byswiftFallbackRun = win.__byswiftFallbackRun || {};
  if (win.__byswiftFallbackRun[scriptId]) {
    return null;
  }
  win.__byswiftFallbackRun[scriptId] = true;

  const cleanCode = rawCode
    .replace(/\/\/\s*==UserScript==[\s\S]*?\/\/\s*==\/UserScript==\s*/m, "")
    .trim();
  if (!cleanCode) {
    return null;
  }

  const gmPrelude = `
    const GM_addStyle = (css) => {
      const s = document.createElement('style');
      s.textContent = String(css || '');
      (document.head || document.documentElement)?.appendChild(s);
      return s;
    };
    const GM_getValue = (k, def) => {
      try {
        const raw = localStorage.getItem('__byswift_gm_${scriptId}_' + k);
        return raw === null ? def : JSON.parse(raw);
      } catch { return def; }
    };
    const GM_setValue = (k, v) => {
      try { localStorage.setItem('__byswift_gm_${scriptId}_' + k, JSON.stringify(v)); } catch {}
    };
    const GM_deleteValue = (k) => {
      try { localStorage.removeItem('__byswift_gm_${scriptId}_' + k); } catch {}
    };
    const GM_log = (...args) => console.log('[GM:${scriptName}]', ...args);
  `;

  try {
    const scriptEl = document.createElement("script");
    scriptEl.textContent = `(() => {\n${gmPrelude}\ntry {\n${cleanCode}\n} catch (e) {\n  console.error('[bySwift Studio Error:${scriptName}]', e);\n}\n})();`;
    (document.head || document.documentElement).appendChild(scriptEl);
    scriptEl.remove();
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export class UserscriptManager {
  private scripts = new Map<string, UserScriptRecord>();
  private loaded = false;
  private readonly logs = new RingBuffer<UserScriptLogEntry>(200);
  private nextLogId = 1;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private onChanged?: () => void;

  constructor(onChanged?: () => void) {
    this.onChanged = onChanged;
  }

  getEngineMode(): UserScriptEngineMode {
    return isUserScriptsAvailable() ? "userScripts" : "scripting-fallback";
  }

  async init(): Promise<void> {
    if (!this.loaded) {
      const data = await chrome.storage.local.get(SCRIPTS_STORAGE_KEY);
      const list = data[SCRIPTS_STORAGE_KEY];
      if (Array.isArray(list)) {
        for (const item of list) {
          if (item && typeof item === "object" && typeof (item as UserScriptRecord).id === "string") {
            const rec = item as UserScriptRecord;
            this.scripts.set(rec.id, rec);
          }
        }
      }
      this.loaded = true;
    }
    await this.syncNativeUserScripts();
  }

  private async persistNow(): Promise<void> {
    await chrome.storage.local.set({
      [SCRIPTS_STORAGE_KEY]: Array.from(this.scripts.values()),
    });
  }

  private schedulePersist(): void {
    if (this.saveTimer) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persistNow();
    }, 800);
  }

  private addLog(entry: Omit<UserScriptLogEntry, "id" | "timestamp">): void {
    this.logs.push({
      id: this.nextLogId++,
      timestamp: Date.now(),
      ...entry,
    });
  }

  getLogs(scriptId?: string, limit = 50): UserScriptLogEntry[] {
    const all = this.logs.toArray().slice().reverse();
    const filtered = scriptId ? all.filter((l) => l.scriptId === scriptId) : all;
    return filtered.slice(0, limit);
  }

  list(options?: { enabledOnly?: boolean; matchUrl?: string }): UserScriptRecord[] {
    let items = Array.from(this.scripts.values());
    if (options?.enabledOnly) {
      items = items.filter((s) => s.enabled);
    }
    if (options?.matchUrl) {
      const url = options.matchUrl;
      items = items.filter((s) => matchesScriptUrl(s, url));
    }
    return items.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private buildCssForScript(script: UserScriptRecord): string {
    const parts: string[] = [];
    if (script.removeSelectors.length > 0) {
      parts.push(
        `${script.removeSelectors.join(", ")} { display: none !important; visibility: hidden !important; pointer-events: none !important; }`
      );
    }
    if (script.unlockScroll) {
      parts.push("html, body { overflow: auto !important; }");
    }
    if (script.css?.trim()) {
      parts.push(script.css.trim());
    }
    return parts.join("\n");
  }

  private buildNativeUserScriptSource(script: UserScriptRecord): string {
    const cssText = this.buildCssForScript(script);
    const cleanCode = script.code
      .replace(/\/\/\s*==UserScript==[\s\S]*?\/\/\s*==\/UserScript==\s*/m, "")
      .trim();

    return `(() => {
  const __id = ${JSON.stringify(script.id)};
  const __name = ${JSON.stringify(script.name)};
  const __css = ${JSON.stringify(cssText)};
  const __selectors = ${JSON.stringify(script.removeSelectors)};
  const __unlock = ${JSON.stringify(script.unlockScroll)};

  const GM_addStyle = (css) => {
    const s = document.createElement('style');
    s.textContent = String(css || '');
    (document.head || document.documentElement)?.appendChild(s);
    return s;
  };
  const GM_getValue = (k, def) => {
    try {
      const raw = localStorage.getItem('__byswift_gm_' + __id + '_' + k);
      return raw === null ? def : JSON.parse(raw);
    } catch { return def; }
  };
  const GM_setValue = (k, v) => {
    try { localStorage.setItem('__byswift_gm_' + __id + '_' + k, JSON.stringify(v)); } catch {}
  };
  const GM_deleteValue = (k) => {
    try { localStorage.removeItem('__byswift_gm_' + __id + '_' + k); } catch {}
  };
  const GM_log = (...args) => console.log('[GM:' + __name + ']', ...args);

  if (__css) {
    GM_addStyle(__css);
  }
  if (__selectors.length > 0 || __unlock) {
    const clean = () => {
      for (const sel of __selectors) {
        try { document.querySelectorAll(sel).forEach((el) => el.remove()); } catch {}
      }
      if (__unlock) {
        if (document.documentElement && document.documentElement.style.overflow === 'hidden') {
          document.documentElement.style.overflow = '';
        }
        if (document.body && document.body.style.overflow === 'hidden') {
          document.body.style.overflow = '';
        }
      }
    };
    const obs = new MutationObserver(clean);
    if (document.documentElement) {
      clean();
      obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
    } else {
      document.addEventListener('DOMContentLoaded', () => {
        clean();
        if (document.documentElement) {
          obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
        }
      }, { once: true });
    }
    window.addEventListener('load', clean, { once: true });
  }
  ${cleanCode ? `try {\n${cleanCode}\n} catch (err) { console.error('[bySwift UserScript:' + __name + ']', err); }` : ""}
  console.log('[bySwift Studio] ' + __name + ' active on ' + location.href);
})();`;
  }

  async syncNativeUserScripts(): Promise<void> {
    const api = getUserScriptsApi();
    if (!api) {
      return;
    }

    try {
      await api.unregister();
    } catch {
      // Ignore if none registered
    }

    if (api.configureWorld) {
      await api
        .configureWorld({
          csp: "script-src 'self' 'unsafe-inline'",
          messaging: false,
        })
        .catch(() => undefined);
    }

    const enabledScripts = Array.from(this.scripts.values()).filter(
      (s) => s.enabled && s.matches.length > 0
    );
    if (enabledScripts.length === 0) {
      return;
    }

    const registrations = enabledScripts.map((script) => ({
      id: script.id,
      matches: script.matches,
      excludeMatches: script.excludes.length ? script.excludes : undefined,
      runAt: script.runAt,
      world: script.world,
      js: [{ code: this.buildNativeUserScriptSource(script) }],
    }));

    try {
      await api.register(registrations);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.addLog({
        scriptId: "system",
        scriptName: "Native userScripts",
        level: "error",
        message: `chrome.userScripts.register failed (falling back to chrome.scripting): ${msg}`,
      });
    }
  }

  async upsert(input: {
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
  }): Promise<{ script: UserScriptRecord; appliedTabs: number; engine: UserScriptEngineMode }> {
    await this.init();

    const parsedRaw = input.rawTampermonkeySource
      ? parseTampermonkeyHeader(input.rawTampermonkeySource)
      : null;

    const resolvedName = input.name?.trim() || parsedRaw?.name || "Untitled bySwift Script";
    const resolvedId =
      input.id?.trim() ||
      Array.from(this.scripts.values()).find(
        (s) => s.name.toLowerCase() === resolvedName.toLowerCase()
      )?.id ||
      slugify(resolvedName);

    const existing = this.scripts.get(resolvedId);
    const now = Date.now();

    const matches =
      input.matches && input.matches.length > 0
        ? input.matches
        : parsedRaw && parsedRaw.matches.length > 0
          ? parsedRaw.matches
          : existing?.matches ?? ["<all_urls>"];

    const excludes =
      input.excludes ?? parsedRaw?.excludes ?? existing?.excludes ?? [];
    const runAt = input.runAt ?? parsedRaw?.runAt ?? existing?.runAt ?? "document_start";
    const world = input.world ?? parsedRaw?.world ?? existing?.world ?? "MAIN";
    const enabled = input.enabled ?? existing?.enabled ?? true;
    const code = input.code ?? parsedRaw?.code ?? existing?.code ?? "";
    const css = input.css !== undefined ? input.css : existing?.css;
    const removeSelectors = input.removeSelectors ?? existing?.removeSelectors ?? [];
    const unlockScroll = input.unlockScroll ?? existing?.unlockScroll ?? false;

    const revisions: UserScriptRevision[] = existing ? [...existing.revisions] : [];
    if (existing) {
      revisions.push({
        version: existing.version,
        updatedAt: existing.updatedAt,
        code: existing.code,
        css: existing.css,
        removeSelectors: existing.removeSelectors,
        unlockScroll: existing.unlockScroll,
      });
      while (revisions.length > MAX_REVISIONS) {
        revisions.shift();
      }
    }

    const record: UserScriptRecord = {
      id: resolvedId,
      name: resolvedName,
      description: input.description ?? parsedRaw?.description ?? existing?.description,
      matches,
      excludes,
      runAt,
      world,
      enabled,
      code,
      css,
      removeSelectors,
      unlockScroll,
      version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      runCount: existing?.runCount ?? 0,
      lastRunAt: existing?.lastRunAt,
      lastError: undefined,
      revisions,
    };

    this.scripts.set(record.id, record);
    await this.persistNow();
    await this.syncNativeUserScripts();

    this.addLog({
      scriptId: record.id,
      scriptName: record.name,
      level: "info",
      message: `${existing ? "Updated" : "Created"} v${record.version} (${record.matches.join(", ")})`,
    });

    let appliedTabs = 0;
    if (input.injectNow !== false && record.enabled) {
      appliedTabs = await this.applyScriptToAllMatchingTabs(record);
    }

    this.onChanged?.();
    return {
      script: record,
      appliedTabs,
      engine: this.getEngineMode(),
    };
  }

  async manage(params: {
    id: string;
    action: "enable" | "disable" | "delete" | "rollback" | "run_now";
  }): Promise<{ ok: boolean; script?: UserScriptRecord; deleted?: boolean; appliedTabs?: number }> {
    await this.init();
    const script = this.scripts.get(params.id);
    if (!script) {
      throw new Error(`Userscript '${params.id}' not found.`);
    }

    if (params.action === "delete") {
      this.scripts.delete(params.id);
      await this.persistNow();
      await this.syncNativeUserScripts();
      this.addLog({
        scriptId: params.id,
        scriptName: script.name,
        level: "info",
        message: "Deleted userscript",
      });
      this.onChanged?.();
      return { ok: true, deleted: true };
    }

    if (params.action === "enable" || params.action === "disable") {
      script.enabled = params.action === "enable";
      script.updatedAt = Date.now();
      await this.persistNow();
      await this.syncNativeUserScripts();
      let appliedTabs = 0;
      if (script.enabled) {
        appliedTabs = await this.applyScriptToAllMatchingTabs(script);
      }
      this.addLog({
        scriptId: script.id,
        scriptName: script.name,
        level: "info",
        message: script.enabled ? `Enabled (applied to ${appliedTabs} tab(s))` : "Disabled",
      });
      this.onChanged?.();
      return { ok: true, script, appliedTabs };
    }

    if (params.action === "rollback") {
      const prev = script.revisions.pop();
      if (!prev) {
        throw new Error(`Userscript '${params.id}' has no previous revision to rollback to.`);
      }
      script.code = prev.code;
      script.css = prev.css;
      script.removeSelectors = prev.removeSelectors ?? [];
      script.unlockScroll = Boolean(prev.unlockScroll);
      script.version = script.version + 1;
      script.updatedAt = Date.now();
      await this.persistNow();
      await this.syncNativeUserScripts();
      const appliedTabs = script.enabled ? await this.applyScriptToAllMatchingTabs(script) : 0;
      this.addLog({
        scriptId: script.id,
        scriptName: script.name,
        level: "info",
        message: `Rolled back to revision v${prev.version} (now v${script.version})`,
      });
      this.onChanged?.();
      return { ok: true, script, appliedTabs };
    }

    // run_now
    const appliedTabs = await this.applyScriptToAllMatchingTabs(script);
    this.onChanged?.();
    return { ok: true, script, appliedTabs };
  }

  async applyScriptToAllMatchingTabs(script: UserScriptRecord): Promise<number> {
    const tabs = await chrome.tabs.query({});
    let applied = 0;
    for (const tab of tabs) {
      if (typeof tab.id !== "number" || !tab.url || isProtectedUrl(tab.url)) {
        continue;
      }
      if (matchesScriptUrl(script, tab.url)) {
        const ok = await this.injectSingleScript(tab.id, tab.url, script, true);
        if (ok) {
          applied++;
        }
      }
    }
    return applied;
  }

  async applyToTab(tabId: number, url: string): Promise<void> {
    await this.init();
    if (!url || isProtectedUrl(url) || !/^https?:\/\//i.test(url)) {
      return;
    }

    const matching = Array.from(this.scripts.values()).filter(
      (s) => s.enabled && matchesScriptUrl(s, url)
    );
    if (matching.length === 0) {
      return;
    }

    for (const script of matching) {
      await this.injectSingleScript(tabId, url, script, false);
    }
  }

  private async injectSingleScript(
    tabId: number,
    url: string,
    script: UserScriptRecord,
    forceCodeRun: boolean
  ): Promise<boolean> {
    const nativeActive = Boolean(getUserScriptsApi());
    const cssText = this.buildCssForScript(script);

    try {
      if (cssText) {
        await chrome.scripting
          .insertCSS({
            target: { tabId },
            css: cssText,
          })
          .catch(() => undefined);
      }

      // Always run the CSP-immune declarative shield in MAIN world (safe & idempotent)
      if (script.removeSelectors.length > 0 || script.unlockScroll) {
        await chrome.scripting.executeScript({
          target: { tabId },
          world: "MAIN",
          injectImmediately: true,
          func: runDeclarativeShieldInPage,
          args: [script.id, script.name, script.removeSelectors, script.unlockScroll],
        });
      }

      // In fallback mode (or explicit run_now on an already-loaded tab), inject custom JS code too
      if ((!nativeActive || forceCodeRun) && script.code.trim()) {
        const execResults = await chrome.scripting.executeScript({
          target: { tabId },
          world: "MAIN",
          injectImmediately: script.runAt === "document_start",
          func: runFallbackUserCodeInPage,
          args: [script.id, script.name, script.code],
        });
        const errText = execResults?.[0]?.result;
        if (typeof errText === "string" && errText) {
          script.lastError = errText;
          this.addLog({
            scriptId: script.id,
            scriptName: script.name,
            tabId,
            url,
            level: "error",
            message: errText,
          });
        }
      }

      script.runCount = (script.runCount ?? 0) + 1;
      script.lastRunAt = Date.now();
      this.schedulePersist();
      this.addLog({
        scriptId: script.id,
        scriptName: script.name,
        tabId,
        url,
        level: "info",
        message: `Injected (${nativeActive ? "native+shield" : "fallback-shield"})`,
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      script.lastError = msg;
      this.schedulePersist();
      this.addLog({
        scriptId: script.id,
        scriptName: script.name,
        tabId,
        url,
        level: "error",
        message: msg,
      });
      return false;
    }
  }
}
