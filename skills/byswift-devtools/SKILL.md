---
name: byswift-devtools
description: Core operator playbook for devtools-mcp-byswift (zero-flag live browser DevTools, Console, Network, Fetch Mocking, DOM, Screenshots, and Batching). Load whenever setting up or operating devtools-byswift in Chrome, Brave, or Edge.
---

# bySwift DevTools MCP — Core Playbook

Use `devtools-byswift` to inspect and debug real logged-in Chromium tabs (Brave, Chrome, Edge) with zero `--remote-debugging-port` flags and zero pairing codes.

## 0. First-Time Extension Setup Handoff (Mandatory for AI Agents)

Whenever you install `devtools-mcp-byswift` from the repository for a user — OR whenever any tool returns `ExtensionNotConnectedError` — **immediately give the user this exact, effortless English checklist** with the **resolved absolute path** to `packages/extension/dist` on their machine:

> **Load the bySwift Chrome/Brave/Edge Extension (30 seconds, 1-time setup):**
> 1. Open `chrome://extensions` (or `brave://extensions` / `edge://extensions`) in your browser.
> 2. Turn **Developer mode** **ON** (top-right toggle).
> 3. Click **Load unpacked** and select this exact folder:
>    `<ABSOLUTE_REPO_PATH>\packages\extension\dist`
> 4. Click **Details** on **DevTools MCP — bySwift** and toggle **Allow User Scripts** **ON** *(Chrome/Brave 138+ — unlocks native CSP-immune `document_start` Tampermonkey scripts; our auto-inject fallback still works even if left off)*.
> 5. Pin the extension icon & open the side panel — **zero pairing codes**, it auto-connects to `127.0.0.1:47923` immediately! Reload/restart your MCP client if you just ran `init`, and you're ready to go.

## Core Workflow
1. **Discover or Open Target Tab:**
   - Call `tabs_list({})` first. Never disturb unrelated user tabs.
   - Attach an existing tab with `tab_attach({ tabId })`, or open a fresh tab with `tab_attach({ url: "https://..." })`.
2. **Batch Deterministic Chains (`devtools_batch`):**
   - Combine sequential steps (`network_mock_set` -> `tab_navigate(reload)` -> `console_read` -> `network_list`) in a single `devtools_batch` turn to slash round-trip latency.
3. **Token-Budget Discipline:**
   - Keep `network_list` and `console_read` filtered (`failedOnly: true`, `level: "error"`, `urlRegex`, `limit`).
   - Use `page_screenshot({ format: "jpeg", quality: 75 })` for fast visual checks; use `png` only when pixel-exact detail is required.
4. **Live Mocking & Trusted Input:**
   - Use `network_mock_set` (`mock`, `block`, `modifyHeaders`) to test edge-case API responses without touching backend servers.
   - Use `page_interact` (`click`, `type`, `key`, `hover`, `scroll`) for trusted CDP input (`isTrusted: true`).
5. **Clean Teardown:**
   - Always call `tab_detach({ tabId })` when finished unless the user explicitly asks to keep the debugger attached.
