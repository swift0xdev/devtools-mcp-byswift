---
name: byswift-userscripts
description: Closed-loop Tampermonkey userscript authoring playbook for devtools-mcp-byswift (userscript_upsert, userscript_list, userscript_manage, userscript_logs). Load when creating, debugging, or persisting browser scripts across page reloads and restarts.
---

# bySwift Userscript Studio — Closed-Loop Authoring

> **First-Time Extension Note:** If the extension is not connected yet, follow Section 0 of `byswift-devtools` (give the user `<REPO_PATH>\packages\extension\dist`, **Developer mode ON**, **Load unpacked**, and **Allow User Scripts ON**).

Scripts saved via `userscript_upsert` persist in `chrome.storage.local` AND mirror to `~/.byswift/devtools/scripts/*.user.js`. They run automatically on matching pages even after `tab_detach`, closing the side panel, or restarting the browser.

## Authoring Rules
1. **Inspect Before Writing:**
   - Attach the target tab (`tab_attach`), inspect DOM (`dom_query` / `runtime_eval`) and Console/Network (`console_read` / `network_list`) to confirm exact selectors, classes, and timing.
2. **Prefer CSP-Immune Declarative Fields + Defensive JS:**
   - Set `removeSelectors` (auto-runs a `MutationObserver` in `MAIN` world), `unlockScroll: true` if overlays lock `body.style.overflow`, and `css` (injected via `chrome.scripting.insertCSS`) so the fix works even on strict-CSP sites.
   - Add `code` for interactive logic (`GM_addStyle`, `GM_getValue`, `GM_setValue`, `GM_log` are provided).
3. **Verify Multi-Page Persistence:**
   - Save with `injectNow: true`, navigate to a second URL matching `@match` via `tab_navigate`, wait briefly (`runtime_eval` + `userscript_logs`), confirm zero errors, then `tab_detach` cleanly.
4. **Safe Iteration:**
   - Updating an existing `id` or `name` automatically pushes the previous version to `revisions` — use `userscript_manage({ id, action: "rollback" })` to revert instantly if needed.
