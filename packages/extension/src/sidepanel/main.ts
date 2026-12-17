import type {
  ExtensionStateSnapshot,
  SecurityAuditReport,
  UserScriptRecord,
  UserScriptRunAt,
} from "@byswift/devtools-protocol";

const statusDot = document.getElementById("statusDot") as HTMLSpanElement;
const statusText = document.getElementById("statusText") as HTMLSpanElement;
const killBtn = document.getElementById("killBtn") as HTMLButtonElement;
const bannerError = document.getElementById("bannerError") as HTMLDivElement;
const modeBadge = document.getElementById("modeBadge") as HTMLSpanElement;
const mockCountPill = document.getElementById("mockCountPill") as HTMLSpanElement;
const endpointMeta = document.getElementById("endpointMeta") as HTMLSpanElement;
const portInput = document.getElementById("portInput") as HTMLInputElement;
const tokenInput = document.getElementById("tokenInput") as HTMLInputElement;
const connectBtn = document.getElementById("connectBtn") as HTMLButtonElement;
const reconnectBtn = document.getElementById("reconnectBtn") as HTMLButtonElement;
const envInfo = document.getElementById("envInfo") as HTMLSpanElement;
const strictToggle = document.getElementById("strictToggle") as HTMLInputElement;
const redactToggle = document.getElementById("redactToggle") as HTMLInputElement;
const attachedCount = document.getElementById("attachedCount") as HTMLSpanElement;
const tabsList = document.getElementById("tabsList") as HTMLDivElement;
const auditList = document.getElementById("auditList") as HTMLDivElement;
const clearAuditBtn = document.getElementById("clearAuditBtn") as HTMLButtonElement;

// Navigation & Scripts Studio elements
const scriptsTabBtn = document.getElementById("scriptsTabBtn") as HTMLButtonElement;
const navTabs = Array.from(document.querySelectorAll<HTMLButtonElement>(".nav-tab"));
const tabPanes = Array.from(document.querySelectorAll<HTMLDivElement>(".tab-pane"));
const engineBadge = document.getElementById("engineBadge") as HTMLSpanElement;
const engineHintRow = document.getElementById("engineHintRow") as HTMLDivElement;
const openExtDetailsBtn = document.getElementById("openExtDetailsBtn") as HTMLButtonElement;
const newScriptBtn = document.getElementById("newScriptBtn") as HTMLButtonElement;
const importScriptBtn = document.getElementById("importScriptBtn") as HTMLButtonElement;
const importFileInput = document.getElementById("importFileInput") as HTMLInputElement;
const scriptsList = document.getElementById("scriptsList") as HTMLDivElement;

const scriptEditorCard = document.getElementById("scriptEditorCard") as HTMLElement;
const editorTitle = document.getElementById("editorTitle") as HTMLSpanElement;
const cancelEditBtn = document.getElementById("cancelEditBtn") as HTMLButtonElement;
const edScriptId = document.getElementById("edScriptId") as HTMLInputElement;
const edName = document.getElementById("edName") as HTMLInputElement;
const edMatches = document.getElementById("edMatches") as HTMLTextAreaElement;
const edRunAt = document.getElementById("edRunAt") as HTMLSelectElement;
const edSelectors = document.getElementById("edSelectors") as HTMLInputElement;
const edUnlockScroll = document.getElementById("edUnlockScroll") as HTMLInputElement;
const edCss = document.getElementById("edCss") as HTMLTextAreaElement;
const edCode = document.getElementById("edCode") as HTMLTextAreaElement;
const saveScriptBtn = document.getElementById("saveScriptBtn") as HTMLButtonElement;

// SecOps elements
const secopsScorePill = document.getElementById("secopsScorePill") as HTMLSpanElement;
const secopsUrlMeta = document.getElementById("secopsUrlMeta") as HTMLDivElement;
const runAuditBtn = document.getElementById("runAuditBtn") as HTMLButtonElement;
const exportReportBtn = document.getElementById("exportReportBtn") as HTMLButtonElement;
const telemWsCount = document.getElementById("telemWsCount") as HTMLDivElement;
const telemJsCount = document.getElementById("telemJsCount") as HTMLDivElement;
const telemMockCount = document.getElementById("telemMockCount") as HTMLDivElement;
const clearMocksBtn = document.getElementById("clearMocksBtn") as HTMLButtonElement;
const secopsSummaryCard = document.getElementById("secopsSummaryCard") as HTMLElement;
const secopsCountsRow = document.getElementById("secopsCountsRow") as HTMLSpanElement;
const secopsFindingsList = document.getElementById("secopsFindingsList") as HTMLDivElement;

let currentState: ExtensionStateSnapshot | null = null;
let formHydrated = false;

for (const btn of navTabs) {
  btn.addEventListener("click", () => {
    const target = btn.dataset.tab;
    for (const b of navTabs) b.classList.toggle("active", b === btn);
    for (const pane of tabPanes) {
      pane.classList.toggle("active", pane.id === `pane-${target}`);
    }
  });
}

function sendPanelMessage<T = { ok: boolean; state?: ExtensionStateSnapshot; error?: string }>(
  payload: Record<string, unknown>
): Promise<T> {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ target: "background", ...payload }, (resp: T) => {
      resolve(resp);
    });
  });
}

function openEditor(script?: UserScriptRecord): void {
  scriptEditorCard.classList.remove("hidden");
  if (script) {
    editorTitle.textContent = `Edit: ${script.name}`;
    edScriptId.value = script.id;
    edName.value = script.name;
    edMatches.value = script.matches.join("\n");
    edRunAt.value = script.runAt;
    edSelectors.value = script.removeSelectors.join(", ");
    edUnlockScroll.checked = script.unlockScroll;
    edCss.value = script.css ?? "";
    edCode.value = script.code;
  } else {
    editorTitle.textContent = "New Userscript";
    edScriptId.value = "";
    edName.value = "";
    const activeTabUrl = currentState?.tabs.find((t) => t.active && !t.protected)?.url;
    let defaultMatch = "*://*/*";
    if (activeTabUrl) {
      try {
        const u = new URL(activeTabUrl);
        defaultMatch = `*://${u.hostname}/*`;
      } catch {
        defaultMatch = "*://*/*";
      }
    }
    edMatches.value = defaultMatch;
    edRunAt.value = "document_start";
    edSelectors.value = "";
    edUnlockScroll.checked = false;
    edCss.value = "";
    edCode.value = "";
  }
}

function closeEditor(): void {
  scriptEditorCard.classList.add("hidden");
}

function renderScripts(state: ExtensionStateSnapshot): void {
  const scripts = state.scripts ?? [];
  scriptsTabBtn.textContent = `Scripts (${scripts.length})`;

  if (state.userscriptEngine === "userScripts") {
    engineBadge.textContent = "Native userScripts";
    engineBadge.className = "pill pill-ok";
    engineHintRow.classList.add("hidden");
  } else {
    engineBadge.textContent = "Auto-Inject Fallback";
    engineBadge.className = "pill pill-cyan";
    engineHintRow.classList.remove("hidden");
  }

  scriptsList.innerHTML = "";
  if (scripts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "card muted-meta";
    empty.textContent =
      "No permanent userscripts saved yet. Ask your AI agent to save one or click '+ New Script'.";
    scriptsList.appendChild(empty);
    return;
  }

  for (const script of scripts) {
    const card = document.createElement("div");
    card.className = `script-card${script.enabled ? "" : " disabled"}`;

    const top = document.createElement("div");
    top.className = "script-top";

    const nameEl = document.createElement("div");
    nameEl.className = "script-name";
    nameEl.textContent = script.name;

    const statusPill = document.createElement("span");
    statusPill.className = script.enabled ? "pill pill-ok" : "pill pill-muted";
    statusPill.textContent = script.enabled
      ? `ON • v${script.version} • ${script.runCount} runs`
      : `OFF • v${script.version}`;

    top.appendChild(nameEl);
    top.appendChild(statusPill);
    card.appendChild(top);

    const matchesWrap = document.createElement("div");
    matchesWrap.className = "script-matches";
    for (const m of script.matches.slice(0, 4)) {
      const chip = document.createElement("span");
      chip.className = "match-chip";
      chip.textContent = m;
      matchesWrap.appendChild(chip);
    }
    card.appendChild(matchesWrap);

    if (script.lastError) {
      const errEl = document.createElement("div");
      errEl.className = "audit-sub";
      errEl.style.color = "#f87171";
      errEl.textContent = `Last error: ${script.lastError}`;
      card.appendChild(errEl);
    }

    const actions = document.createElement("div");
    actions.className = "script-actions";

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "mini-btn";
    toggleBtn.textContent = script.enabled ? "Disable" : "Enable";
    toggleBtn.addEventListener("click", () => {
      void sendPanelMessage({
        type: "PANEL_MANAGE_SCRIPT",
        id: script.id,
        action: script.enabled ? "disable" : "enable",
      }).then((res) => {
        if (res?.state) render(res.state);
      });
    });

    const runBtn = document.createElement("button");
    runBtn.className = "mini-btn";
    runBtn.textContent = "Run Now";
    runBtn.addEventListener("click", () => {
      void sendPanelMessage({
        type: "PANEL_MANAGE_SCRIPT",
        id: script.id,
        action: "run_now",
      }).then((res) => {
        if (res?.state) render(res.state);
      });
    });

    const editBtn = document.createElement("button");
    editBtn.className = "mini-btn";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openEditor(script));

    const exportBtn = document.createElement("button");
    exportBtn.className = "mini-btn";
    exportBtn.textContent = ".user.js";
    exportBtn.addEventListener("click", () => {
      void sendPanelMessage<{ ok: boolean; filename?: string; content?: string }>({
        type: "PANEL_EXPORT_SCRIPT",
        id: script.id,
      }).then((res) => {
        if (!res?.ok || !res.content) return;
        const blob = new Blob([res.content], { type: "text/javascript;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = res.filename || `${script.id}.user.js`;
        a.click();
        URL.revokeObjectURL(url);
      });
    });

    actions.appendChild(toggleBtn);
    actions.appendChild(runBtn);
    actions.appendChild(editBtn);

    if (script.revisions && script.revisions.length > 0) {
      const rbBtn = document.createElement("button");
      rbBtn.className = "mini-btn";
      rbBtn.textContent = "Rollback";
      rbBtn.addEventListener("click", () => {
        void sendPanelMessage({
          type: "PANEL_MANAGE_SCRIPT",
          id: script.id,
          action: "rollback",
        }).then((res) => {
          if (res?.state) render(res.state);
        });
      });
      actions.appendChild(rbBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.className = "mini-btn danger";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => {
      void sendPanelMessage({
        type: "PANEL_MANAGE_SCRIPT",
        id: script.id,
        action: "delete",
      }).then((res) => {
        if (res?.state) render(res.state);
      });
    });

    actions.appendChild(exportBtn);
    actions.appendChild(delBtn);
    card.appendChild(actions);
    scriptsList.appendChild(card);
  }
}

function render(state: ExtensionStateSnapshot): void {
  currentState = state;

  if (!formHydrated) {
    portInput.value = String(state.port);
    formHydrated = true;
  }

  strictToggle.checked = state.policyMode === "strict";
  redactToggle.checked = state.redactSecrets;
  endpointMeta.textContent = `ws://127.0.0.1:${state.port}`;
  mockCountPill.textContent = `${state.mockRulesCount ?? 0} mocks`;
  mockCountPill.className =
    (state.mockRulesCount ?? 0) > 0 ? "pill pill-cyan" : "pill pill-muted";

  if (state.connected) {
    statusDot.className = "dot dot-on";
    statusText.textContent = `Connected • 127.0.0.1:${state.port}`;
    modeBadge.textContent = state.authMode === "token" ? "Token Ready" : "Auto-Connected";
    modeBadge.className = "pill pill-ok";
  } else if (state.connecting) {
    statusDot.className = "dot dot-wait";
    statusText.textContent = `Connecting to 127.0.0.1:${state.port}...`;
    modeBadge.textContent = "Connecting";
    modeBadge.className = "pill pill-cyan";
  } else {
    statusDot.className = "dot dot-off";
    statusText.textContent = "Waiting for MCP server";
    modeBadge.textContent = state.authMode === "token" ? "Token Mode" : "Auto-Connect";
    modeBadge.className = "pill pill-muted";
  }

  if (state.killSwitchActive) {
    killBtn.textContent = "▶ Resume Agent";
    killBtn.className = "kill-btn resume";
  } else {
    killBtn.textContent = "■ STOP";
    killBtn.className = "kill-btn";
  }

  if (state.lastError && !state.connected) {
    bannerError.textContent = state.lastError;
    bannerError.classList.remove("hidden");
  } else {
    bannerError.classList.add("hidden");
  }

  const chromeVer = state.chromeVersion ? `Chrome ${state.chromeVersion}` : "Chromium";
  const usStatus = state.userScriptsAvailable ? "userScripts ON" : "fallback ready";
  envInfo.textContent = `${chromeVer} • ${usStatus}`;

  attachedCount.textContent = `${state.attachedTabIds.length} attached`;

  tabsList.innerHTML = "";
  if (state.tabs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-meta";
    empty.textContent = "No open tabs found.";
    tabsList.appendChild(empty);
  } else {
    for (const tab of state.tabs) {
      const row = document.createElement("div");
      row.className = `tab-item${tab.attached ? " attached" : ""}`;

      const meta = document.createElement("div");
      meta.className = "tab-meta";

      const titleEl = document.createElement("div");
      titleEl.className = "tab-title";
      titleEl.textContent = `#${tab.tabId} ${tab.title || "(Untitled)"}`;

      const urlEl = document.createElement("div");
      urlEl.className = "tab-url";
      urlEl.textContent = tab.url || "";

      meta.appendChild(titleEl);
      meta.appendChild(urlEl);

      const btn = document.createElement("button");
      btn.className = `tab-btn${tab.attached ? " detach" : ""}`;
      if (tab.protected) {
        btn.textContent = "Protected";
        btn.disabled = true;
      } else if (tab.attached) {
        btn.textContent = "Detach";
        btn.addEventListener("click", () => {
          void sendPanelMessage({ type: "PANEL_DETACH_TAB", tabId: tab.tabId }).then((res) => {
            if (res?.state) render(res.state);
          });
        });
      } else {
        btn.textContent = "Attach";
        btn.addEventListener("click", () => {
          void sendPanelMessage({ type: "PANEL_ATTACH_TAB", tabId: tab.tabId }).then((res) => {
            if (res?.error) {
              bannerError.textContent = res.error;
              bannerError.classList.remove("hidden");
            }
            if (res?.state) render(res.state);
          });
        });
      }

      row.appendChild(meta);
      row.appendChild(btn);
      tabsList.appendChild(row);
    }
  }

  renderScripts(state);
  renderSecOps(state);

  auditList.innerHTML = "";
  if (state.auditLog.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted-meta";
    empty.textContent = "No MCP tool calls yet.";
    auditList.appendChild(empty);
  } else {
    for (const item of state.auditLog.slice(0, 50)) {
      const card = document.createElement("div");
      card.className = "audit-item";

      const top = document.createElement("div");
      top.className = "audit-top";

      const methodEl = document.createElement("span");
      methodEl.className = "audit-method";
      methodEl.textContent = item.method;

      const badge = document.createElement("span");
      badge.className = item.ok ? "pill pill-ok" : "pill pill-err";
      badge.textContent = item.ok ? `${item.durationMs}ms` : "ERR";

      top.appendChild(methodEl);
      top.appendChild(badge);

      const sub = document.createElement("div");
      sub.className = "audit-sub";
      const timeStr = new Date(item.timestamp).toLocaleTimeString();
      sub.textContent = item.errorMessage
        ? `${timeStr} • ${item.summary} — ${item.errorMessage}`
        : `${timeStr} • ${item.summary}`;

      card.appendChild(top);
      card.appendChild(sub);
      auditList.appendChild(card);
    }
  }
}

function renderSecOps(state: ExtensionStateSnapshot): void {
  telemWsCount.textContent = String(state.wsFramesCount ?? 0);
  telemJsCount.textContent = String(state.scriptsParsedCount ?? 0);
  telemMockCount.textContent = String(state.mockRulesCount ?? 0);

  const report = state.lastAuditReport as SecurityAuditReport | undefined;
  if (!report) {
    secopsScorePill.textContent = "Not audited";
    secopsScorePill.className = "pill pill-muted";
    secopsSummaryCard.classList.add("hidden");
    return;
  }

  secopsScorePill.textContent = `Score: ${report.score}/100`;
  secopsScorePill.className =
    report.score >= 80 ? "pill pill-ok" : report.score >= 50 ? "pill pill-warn" : "pill pill-err";
  secopsUrlMeta.textContent = `${report.url} (${report.cookiesAudited} cookies, ${report.sourceMapsFound.length} maps, ${report.jwtsDecoded.length} JWTs)`;

  secopsSummaryCard.classList.remove("hidden");
  secopsCountsRow.innerHTML = "";
  const badges: Array<[string, number, string]> = [
    ["CRIT", report.counts.critical, "pill-err"],
    ["HIGH", report.counts.high, "pill-err"],
    ["MED", report.counts.medium, "pill-warn"],
    ["LOW", report.counts.low, "pill-cyan"],
    ["INFO", report.counts.info, "pill-muted"],
  ];
  for (const [label, count, cls] of badges) {
    if (count === 0) continue;
    const p = document.createElement("span");
    p.className = `pill ${cls}`;
    p.textContent = `${label}:${count}`;
    secopsCountsRow.appendChild(p);
  }

  secopsFindingsList.innerHTML = "";
  if (report.findings.length === 0) {
    const okEl = document.createElement("div");
    okEl.className = "muted-meta";
    okEl.textContent = "No passive findings detected on this target.";
    secopsFindingsList.appendChild(okEl);
  } else {
    for (const f of report.findings) {
      const card = document.createElement("div");
      card.className = "finding-card";

      const top = document.createElement("div");
      top.className = "audit-top";
      const titleEl = document.createElement("span");
      titleEl.className = "audit-method";
      titleEl.textContent = f.title;
      const sevPill = document.createElement("span");
      const sevCls =
        f.severity === "critical" || f.severity === "high"
          ? "pill-err"
          : f.severity === "medium"
            ? "pill-warn"
            : f.severity === "low"
              ? "pill-cyan"
              : "pill-muted";
      sevPill.className = `pill ${sevCls}`;
      sevPill.textContent = f.severity.toUpperCase();
      top.appendChild(titleEl);
      top.appendChild(sevPill);
      card.appendChild(top);

      const det = document.createElement("div");
      det.className = "audit-sub";
      det.textContent = `${f.detail} Fix: ${f.remediation}`;
      card.appendChild(det);

      if (f.evidence) {
        const ev = document.createElement("div");
        ev.className = "finding-evidence";
        ev.textContent = f.evidence;
        card.appendChild(ev);
      }

      secopsFindingsList.appendChild(card);
    }
  }
}

runAuditBtn.addEventListener("click", () => {
  runAuditBtn.disabled = true;
  runAuditBtn.textContent = "Auditing...";
  void sendPanelMessage<{ ok: boolean; state?: ExtensionStateSnapshot; error?: string }>({
    type: "PANEL_RUN_AUDIT",
  }).then((res) => {
    runAuditBtn.disabled = false;
    runAuditBtn.textContent = "Run Passive Audit";
    if (!res?.ok && res?.error) {
      bannerError.textContent = res.error;
      bannerError.classList.remove("hidden");
    }
    if (res?.state) render(res.state);
  });
});

exportReportBtn.addEventListener("click", () => {
  void sendPanelMessage<{ ok: boolean; filename?: string; content?: string; error?: string }>({
    type: "PANEL_EXPORT_REPORT",
  }).then((res) => {
    if (!res?.ok || !res.content) {
      bannerError.textContent = res?.error ?? "Run Passive Audit first.";
      bannerError.classList.remove("hidden");
      return;
    }
    const blob = new Blob([res.content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = res.filename || "byswift-secops-report.json";
    a.click();
    URL.revokeObjectURL(url);
  });
});

clearMocksBtn.addEventListener("click", () => {
  void sendPanelMessage({ type: "PANEL_CLEAR_ALL_MOCKS" }).then((res) => {
    if (res?.state) render(res.state);
  });
});

newScriptBtn.addEventListener("click", () => openEditor());
cancelEditBtn.addEventListener("click", () => closeEditor());

openExtDetailsBtn.addEventListener("click", () => {
  void sendPanelMessage({ type: "PANEL_OPEN_EXT_DETAILS" });
});

importScriptBtn.addEventListener("click", () => importFileInput.click());
importFileInput.addEventListener("change", async () => {
  const file = importFileInput.files?.[0];
  if (!file) return;
  const text = await file.text();
  importFileInput.value = "";
  void sendPanelMessage({
    type: "PANEL_UPSERT_SCRIPT",
    script: {
      name: file.name.replace(/\.user\.js$|\.js$/i, ""),
      rawTampermonkeySource: text,
      injectNow: true,
    },
  }).then((res) => {
    if (res?.state) render(res.state);
  });
});

saveScriptBtn.addEventListener("click", () => {
  const matches = edMatches.value
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const removeSelectors = edSelectors.value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  void sendPanelMessage({
    type: "PANEL_UPSERT_SCRIPT",
    script: {
      id: edScriptId.value.trim() || undefined,
      name: edName.value.trim() || "Untitled bySwift Script",
      matches: matches.length ? matches : ["<all_urls>"],
      runAt: edRunAt.value as UserScriptRunAt,
      removeSelectors,
      unlockScroll: edUnlockScroll.checked,
      css: edCss.value,
      code: edCode.value,
      enabled: true,
      injectNow: true,
    },
  }).then((res) => {
    closeEditor();
    if (res?.state) render(res.state);
  });
});

connectBtn.addEventListener("click", () => {
  const port = Number(portInput.value) || 47923;
  const rawToken = tokenInput.value.trim();
  void sendPanelMessage({
    type: "PANEL_SET_CONFIG",
    port,
    token: rawToken,
    policyMode: strictToggle.checked ? "strict" : "standard",
    redactSecrets: redactToggle.checked,
  }).then((res) => {
    if (res?.state) render(res.state);
  });
});

reconnectBtn.addEventListener("click", () => {
  void sendPanelMessage({ type: "PANEL_RECONNECT" }).then((res) => {
    if (res?.state) render(res.state);
  });
});

killBtn.addEventListener("click", () => {
  const type = currentState?.killSwitchActive ? "PANEL_RESUME" : "PANEL_KILL_SWITCH";
  void sendPanelMessage({ type }).then((res) => {
    if (res?.state) render(res.state);
  });
});

strictToggle.addEventListener("change", () => {
  void sendPanelMessage({
    type: "PANEL_SET_CONFIG",
    policyMode: strictToggle.checked ? "strict" : "standard",
  }).then((res) => {
    if (res?.state) render(res.state);
  });
});

redactToggle.addEventListener("change", () => {
  void sendPanelMessage({
    type: "PANEL_SET_CONFIG",
    redactSecrets: redactToggle.checked,
  }).then((res) => {
    if (res?.state) render(res.state);
  });
});

clearAuditBtn.addEventListener("click", () => {
  void sendPanelMessage({ type: "PANEL_CLEAR_AUDIT" }).then((res) => {
    if (res?.state) render(res.state);
  });
});

chrome.runtime.onMessage.addListener((message) => {
  if (message?.target === "sidepanel" && message?.type === "PANEL_STATE_UPDATE" && message.state) {
    render(message.state as ExtensionStateSnapshot);
  }
});

void sendPanelMessage<{ ok: boolean; state?: ExtensionStateSnapshot }>({
  type: "PANEL_GET_STATE",
}).then((res) => {
  if (res?.state) {
    render(res.state);
  }
});
