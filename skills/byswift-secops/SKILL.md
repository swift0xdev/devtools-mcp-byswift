---
name: byswift-secops
description: Defensive security auditing, authorized bug-bounty recon, JS bundle reverse-engineering, and interactive breakpoint debugging playbook for devtools-mcp-byswift (security_audit, api_surface_map, sources_search, debugger_breakpoint, network_replay, websocket_frames).
---

# bySwift SecOps & Deep F12 — Authorized Auditing Playbook

> **First-Time Extension Note:** If the extension is not connected yet, follow Section 0 of `byswift-devtools` (give the user `<REPO_PATH>\packages\extension\dist`, **Developer mode ON**, **Load unpacked**, and **Allow User Scripts ON**).

Use this playbook strictly for authorized security assessments, defensive OWASP posture reviews, and client-side debugging in your own browser sessions.

## Workflow
1. **Passive Baseline (`security_audit` + `api_surface_map`):**
   - Attach the target tab (`tab_attach`) and reload (`tab_navigate({ action: "reload", waitUntil: "networkIdle" })`) so full document response headers and all JS bundles are captured.
   - Run `security_audit({ tabId })` to inspect CSP, HSTS, XFO, XCTO, CORS policies, cookie security flags (`HttpOnly`/`Secure`/`SameSite`), exposed `.map` source maps, masked client-secret patterns, and read-only JWT payloads.
   - Run `api_surface_map({ tabId })` to catalog observed XHR/Fetch endpoints alongside `/api/...` & `/graphql` routes referenced inside loaded JS bundles.
2. **JS Bundle Analysis (`sources_list`, `sources_search`, `sources_read`):**
   - Search minified bundles with `sources_search` (e.g., `fetch(`, `authorization`, `postMessage`, `innerHTML`).
   - Read specific line ranges with `sources_read({ prettyPrintMinified: true })`.
3. **Interactive Breakpoints & WebSockets (`debugger_breakpoint`, `debugger_control`, `debugger_inspect_frame`, `websocket_frames`):**
   - Set line/conditional breakpoints (`set_line`) or XHR URL breakpoints (`set_xhr`), trigger the UI flow via `page_interact`, inspect call stack & closure scopes with `debugger_inspect_frame`, then `debugger_control({ action: "resume" })`.
   - Inspect live WebSocket traffic with `websocket_frames`.
4. **Authenticated Request Verification (`network_replay` & `storage_manage`):**
   - Replay a single captured request via `network_replay({ tabId, requestId })` inside the page's authenticated context to verify server-side authorization and response headers.
   - Inspect `localStorage`, `sessionStorage`, and `cookies` via `storage_manage`.
