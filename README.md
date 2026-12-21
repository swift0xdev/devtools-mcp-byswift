<div align="center">

<img src="docs/assets/byswift-devtools-banner.jpg" alt="DevTools MCP — bySwift" width="100%" />

<br /><br />

<img src="docs/assets/byswift-devtools-logo.jpg" alt="bySwift DevTools MCP Logo" width="112" />

# DEVTOOLS MCP — bySwift

**The only Browser DevTools & SecOps MCP worth running.**

Zero-flag F12 control inside your **real, logged-in Chrome, Brave, or Edge**. **31 MCP tools**, **Passive OWASP SecOps Auditor**, **Interactive JS Debugger & Bundle Search**, **Live Fetch Mocking & Authenticated Replay**, **WebSocket Frame Inspector**, **Permanent Tampermonkey Userscript Studio**, **4-Tab Workbench HUD**, and **3 Bundled Agent Skills** — with **zero pairing codes** and instant auto-connect.

<br />

[![Tools](https://img.shields.io/badge/MCP%20Tools-31%20Full%20F12-050811?style=flat-square&labelColor=050811&color=22D3EE)](#complete-31-tool-surface)
[![Zero Config](https://img.shields.io/badge/Auth-Zero--Config%20Auto--Connect-050811?style=flat-square&color=10B981)](#30-second-setup)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Brave%20%7C%20Edge-050811?style=flat-square&color=0C76E0)](#30-second-setup)
[![Userscripts](https://img.shields.io/badge/Userscripts-Permanent%20MV3%20Studio-050811?style=flat-square&color=A855F7)](#permanent-tampermonkey-userscript-studio)
[![SecOps](https://img.shields.io/badge/SecOps-Passive%20OWASP%20Auditor-050811?style=flat-square&color=F59E0B)](#built-for-developers-bug-bounty-hunters--ethical-hackers)
[![License](https://img.shields.io/badge/License-MIT-050811?style=flat-square&color=64748B)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/swift0xdev-devtools-mcp-byswift-fmp2yd?v=48db9c5dc26058e6def9d806c464d22d)](https://m8ven.ai/mcp/swift0xdev-devtools-mcp-byswift-fmp2yd?s=readme)

[Agent Auto-Setup (`AGENTS.md`)](AGENTS.md) &nbsp;·&nbsp; [31 MCP Tools](#complete-31-tool-surface) &nbsp;·&nbsp; [Permanent Userscripts](#permanent-tampermonkey-userscript-studio) &nbsp;·&nbsp; [SecOps Workbench](#built-for-developers-bug-bounty-hunters--ethical-hackers) &nbsp;·&nbsp; [Security](SECURITY.md)

</div>

---

## Everybody Else Ships Half-Baked Toys. We Shipped the Entire F12 Workbench.

Every other browser MCP forces you to choose between bad trade-offs:
- **Official DevTools MCPs** spawn a sterile headless/isolated profile — throwing away your logins, cookies, extensions, and VPN — or demand restarting your entire browser with `--remote-debugging-port=9222`.
- **Thin Extension MCPs** only click buttons and dump basic console logs — zero JS breakpoints, zero Fetch mocking, zero bundle search, zero SecOps.
- **Tampermonkey MCPs** write userscripts **completely blind** — no Console, no Network, no DOM, no verification loop.

**DevTools MCP — bySwift** unifies all of F12 inside one **zero-flag Chrome MV3 Extension + TypeScript MCP Server** that auto-connects in `0 ms` to your daily browser.

---

## Let Your Agent Install It (Zero Effort)

Drop this prompt into **Antigravity (`agy`)**, **Claude Code**, **Cursor**, **Codex**, **OpenCode**, **Windsurf**, or **Cline**:

```text
Clone and set up https://github.com/swift0xdev/devtools-mcp-byswift on this machine by following its AGENTS.md instructions, run init + doctor + tests, and give me the exact extension folder path and steps to load it in my browser.
```

Your AI agent clones the repo, builds all 3 packages, registers the MCP server, installs all **3 bundled Agent Skills** (`byswift-devtools`, `byswift-userscripts`, `byswift-secops`), and hands you the exact path to load in Chrome/Brave/Edge.

---

## 30-Second Setup

### 1. Build & Wire the MCP Server
```bash
git clone https://github.com/swift0xdev/devtools-mcp-byswift.git
cd devtools-mcp-byswift
npm install
npm run build
node packages/mcp-server/dist/cli.js init
node packages/mcp-server/dist/cli.js doctor
```

### 2. Load the Extension in Chrome / Brave / Edge
1. Open **`chrome://extensions`** *(or `brave://extensions` / `edge://extensions`)*.
2. Toggle **Developer mode** **ON** (top-right).
3. Click **Load unpacked** and select:
   `<your-repo-path>/packages/extension/dist` *(or grab the prebuilt `.zip` from [Releases](https://github.com/swift0xdev/devtools-mcp-byswift/releases))*.
4. Click **Details** on **DevTools MCP — bySwift** and toggle **Allow User Scripts** **ON** *(Chrome/Brave 138+ — unlocks native CSP-immune `document_start` Tampermonkey execution; our automatic fallback works even if left off)*.
5. Open the side panel — **zero pairing codes**, it immediately displays **`Auto-Connected`** on `127.0.0.1:47923`.

---

## Why Nothing Else Comes Close

| Capability | **bySwift DevTools MCP** | `chrome-devtools-mcp` | `browser-tools-mcp` | `browsermcp` | `tampermonkey-mcp` |
|---|:---:|:---:|:---:|:---:|:---:|
| **Zero-Flag Daily Browser (Keep Logins & Cookies)** | **Yes (MV3)** | Debug Port / Fresh Profile | Yes | Yes | N/A |
| **Zero Pairing Codes (Origin-Locked Auto-Connect)** | **Yes** | N/A | Varies | 6-digit code | Manual |
| **Permanent Tampermonkey Userscript Studio** | **Native + Fallback** | No | No | No | Blind CRUD |
| **Live Fetch Request/Response Mocking & Blocking** | **Yes** | No | No | No | No |
| **Interactive JS Breakpoints, Stepping & Scopes** | **Yes** | Partial | No | No | No |
| **JS Bundle Search + Minified Pretty-Printer** | **Yes** | No | No | No | No |
| **WebSocket Frames + Authenticated Replay** | **Yes** | No | No | No | No |
| **Passive OWASP SecOps Audit + API Surface Map** | **Built-In (0–100)** | No | Basic | No | No |
| **15-Step Compound `devtools_batch` Tool** | **Yes** | No | No | No | No |
| **4-Tab Workbench + `■ STOP` Kill Switch** | **Yes** | No | No | Basic | No |

---

## Built for Developers, Bug Bounty Hunters & Ethical Hackers

> Strictly designed for **authorized security assessments, defensive OWASP posture reviews, and client-side debugging** in your own browser sessions.

- **`security_audit` (1-Click OWASP Posture Score `0–100`):** Audits CSP (`unsafe-inline`, `unsafe-eval`, `frame-ancestors`), HSTS, X-Frame-Options, XCTO, Referrer-Policy, Permissions-Policy, COOP, CORS misconfigurations (`ACAO: *` + `ACAC: true`, reflected origins), Cookie security flags (`HttpOnly`, `Secure`, `SameSite`), exposed `.map` source maps, **masked** client-side secret patterns (`AKIA`, `AIza`, `sk_live`, `ghp_`, PEM headers), and **read-only JWT decoding** (signature stripped, `alg: none` & expiration flagged).
- **`api_surface_map`:** Automatically inventories every observed XHR/Fetch request alongside `/api/...`, `/v1/...`, `/graphql`, and `/rest/...` endpoints extracted directly from loaded JavaScript bundles.
- **`sources_list` / `sources_search` / `sources_read`:** Grep across minified SPA bundles in real time and read clean line-sliced, auto-beautified source code.
- **`debugger_breakpoint` / `debugger_control` / `debugger_inspect_frame`:** Drop conditional line breakpoints or XHR URL breakpoints, step through obfuscated client logic, inspect local/closure scope variables, and evaluate expressions inside paused call frames.
- **`network_replay` & `websocket_frames`:** Inspect live bidirectional WebSocket frames and replay single requests inside the page's authenticated context (`credentials: "include"`).
- **4-Tab Sidepanel SecOps View:** Run a passive audit with one click, inspect severity badges (`CRIT` / `HIGH` / `MED` / `LOW` / `INFO`), monitor live WS/JS/Mock counters, and **Export JSON** reports straight from the browser.

---

## Permanent Tampermonkey Userscript Studio

AI agents shouldn't write throwaway `eval()` snippets that vanish on refresh. With `userscript_upsert`:
1. The agent inspects the live DOM/Network/Console, crafts a fix, and saves it permanently into `chrome.storage.local` + mirrors a standard `.user.js` file to `~/.byswift/devtools/scripts/`.
2. **Dual-Tier Execution Engine:** Uses Chrome's native `chrome.userScripts` (`MAIN` / `USER_SCRIPT` with `GM_addStyle`, `GM_getValue`, `GM_setValue`, `GM_log`) when **Allow User Scripts** is enabled, AND automatically runs a CSP-immune `chrome.scripting` + `MutationObserver` fallback out of the box when it's not.
3. **Follows You Everywhere:** Scripts keep executing across every page navigation, new tab, closed side panel, detached debugger, and browser restart — with full **Enable / Disable / Run Now / Edit / Version Rollback / Import & Export `.user.js`** controls in the **Scripts** tab.

---

## Complete 31-Tool Surface

<details>
<summary><b>Click to expand all 31 MCP tools across 7 categories</b></summary>

| Group | Tools |
|---|---|
| **Tabs & Navigation (4)** | `tabs_list`, `tab_attach`, `tab_detach`, `tab_navigate` |
| **Console & Live JS (3)** | `console_read`, `console_clear`, `runtime_eval` |
| **Network, Mocking & Replay (6)** | `network_list`, `network_detail`, `network_mock_set`, `network_mock_manage`, `network_replay`, `websocket_frames` |
| **DOM, Interaction & Visual (3)** | `dom_query`, `page_interact`, `page_screenshot` |
| **JS Sources & Breakpoint Debugger (6)** | `sources_list`, `sources_search`, `sources_read`, `debugger_breakpoint`, `debugger_control`, `debugger_inspect_frame` |
| **Storage & Permanent Userscripts (5)** | `storage_manage`, `userscript_list`, `userscript_upsert`, `userscript_manage`, `userscript_logs` |
| **SecOps & Power Tools (4)** | `security_audit`, `api_surface_map`, `devtools_batch`, `cdp_raw` |

</details>

---

## Part of the bySwift Ecosystem

- **[`swift0xdev/ghosthand-computer-use`](https://github.com/swift0xdev/ghosthand-computer-use)** — Native Windows 10/11 Computer-Use MCP (`3 ms` COM UIA, 60 FPS Arctic Frost HUD, Input Shield, WinRT OCR & CDP).
- **[`swift0xdev/devtools-mcp-byswift`](https://github.com/swift0xdev/devtools-mcp-byswift)** — Zero-flag Browser DevTools, SecOps & Permanent Userscript Studio MCP (Chrome, Brave, Edge).
