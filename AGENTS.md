# AGENTS.md — Autonomous Setup & User Handoff Playbook for AI Agents

> **Are you an AI coding agent (Antigravity / `agy`, Claude Code, Cursor, OpenCode, Codex CLI, Windsurf, Cline) whose user just gave you this repository URL?**
> Follow these exact steps in order — build, wire the MCP server, install the 3 bundled skills, and hand the user the exact browser extension loading instructions.

---

## 0. Pre-Flight Check

Verify Node.js `>= 20` and `npm`:

```bash
node -v
npm -v
```

---

## 1. Clone, Install, Build & Verify

If not already cloned, clone to a clean permanent directory (for example `~/devtools-mcp-byswift` or `%USERPROFILE%\devtools-mcp-byswift`):

```bash
git clone https://github.com/swift0xdev/devtools-mcp-byswift.git
cd devtools-mcp-byswift
npm install
npm run build
npm test
```

Expected result:
- `npm run build` builds `@byswift/devtools-protocol`, `devtools-mcp-byswift`, and `@byswift/devtools-extension` (`packages/extension/dist/`) cleanly.
- `npm test` passes all unit tests (`0` failures).

---

## 2. Wire Your MCP Client + Install All 3 Agent Skills

Run the 1-command initializer and diagnostics from the repo root:

```bash
node packages/mcp-server/dist/cli.js init
node packages/mcp-server/dist/cli.js doctor
```

`init` automatically:
1. Registers `devtools-byswift` in Antigravity (`~/.gemini/config/mcp_config.json`) using the exact absolute path to `node` and `packages/mcp-server/dist/cli.js serve`.
2. Installs the 3 bundled operator skills (`byswift-devtools`, `byswift-userscripts`, `byswift-secops`) into `~/.gemini/config/skills/`.

If you are running inside **Claude Code / Cursor / Codex / Windsurf / Cline**, add this server entry to your client's MCP config (using the absolute repo path):

```json
{
  "mcpServers": {
    "devtools-byswift": {
      "command": "node",
      "args": ["<ABSOLUTE_REPO_PATH>/packages/mcp-server/dist/cli.js", "serve"]
    }
  }
}
```

---

## 3. Mandatory User Handoff (Give Exact Path + 5-Step Browser Guide)

Once the build and MCP registration finish, **always present this exact, copy-ready guide in clear English** with `<ABSOLUTE_REPO_PATH>` replaced by the real resolved path on disk:

> Your **DevTools MCP — bySwift** server & skills are built and registered! Complete this quick **30-second browser step** to connect your live Chrome / Brave / Edge session:
>
> 1. Open **`chrome://extensions`** (or **`brave://extensions`** / **`edge://extensions`**) in your browser.
> 2. Toggle **Developer mode** **ON** in the top-right corner.
> 3. Click **Load unpacked** and select this exact folder:
>    `<ABSOLUTE_REPO_PATH>/packages/extension/dist`
> 4. Click **Details** on **DevTools MCP — bySwift** and turn **Allow User Scripts** **ON** *(Chrome/Brave 138+ — unlocks native CSP-immune `document_start` Tampermonkey scripts; our auto-inject fallback still works even if left off)*.
> 5. Pin the extension icon & open the side panel — **no pairing codes needed**, it auto-connects to `127.0.0.1:47923`. Reload/restart your MCP client and you're live!
