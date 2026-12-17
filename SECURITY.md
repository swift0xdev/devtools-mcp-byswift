# Security Policy & Architecture — DevTools MCP (bySwift)

## 1. Local Bridge & CSWSH Protection
- The MCP WebSocket bridge binds strictly to `127.0.0.1` (default port `47923`) — never `0.0.0.0`.
- **Origin-Locked Handshake:** Any WebSocket upgrade carrying a web origin (`http://`, `https://`, `file://`, `null`) is rejected immediately with `403 Forbidden`. Only `chrome-extension://` origins are accepted, blocking Cross-Site WebSocket Hijacking (CSWSH) even in zero-config auto-connect mode.
- **Optional Token Mode:** Pass `--token <secret>` or set `BYSWIFT_DEVTOOLS_TOKEN` (or configure via the Sidepanel **Advanced** drawer) for environments requiring explicit shared-secret verification.

## 2. Browser Operator Controls
- **Strict Per-Tab Opt-In Mode:** Toggle **Strict Per-Tab Opt-In** in the Sidepanel so the AI agent can only see and attach to tabs you explicitly approve.
- **Protected Origin Blocklist:** `chrome://`, `brave://`, `edge://`, `about:`, `chrome-extension://`, and password-manager domains are blocked from debugger attachment, script injection, and cookie inspection.
- **Secret Redaction Guard:** Enabled by default. Masks `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, and `Bearer` headers in `network_detail`, `network_replay`, and `storage_manage(cookies)` responses.
- **Master `■ STOP` Kill Switch:** One click immediately detaches all active `chrome.debugger` sessions and blocks all incoming MCP RPC calls until you click **Resume Agent**.

## 3. Authorized Security Research & Bug Bounty Use
The `security_audit`, `api_surface_map`, `sources_*`, `debugger_*`, `websocket_frames`, and `network_replay` tools are built strictly for **authorized security assessments, defensive OWASP posture reviews, and client-side debugging** on targets where you hold explicit permission.

## 4. Reporting Vulnerabilities
Please report security issues privately via GitHub Security Advisories on [`swift0xdev/devtools-mcp-byswift`](https://github.com/swift0xdev/devtools-mcp-byswift/security/advisories).
