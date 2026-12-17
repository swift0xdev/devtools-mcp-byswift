#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BRAND_NAME, PACKAGE_NAME, PROTOCOL_VERSION } from "@byswift/devtools-protocol";
import { getPairingCode, loadOrCreateConfig } from "./config.js";
import { startMcpServer } from "./server.js";

function parseFlags(argv: string[]): { command: string; port?: number; token?: string } {
  const positional: string[] = [];
  let port: number | undefined;
  let token: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--port" && argv[i + 1]) {
      port = Number(argv[++i]);
    } else if (arg === "--token" && argv[i + 1]) {
      token = argv[++i];
    } else if (arg === "-h" || arg === "--help") {
      return { command: "help" };
    } else {
      positional.push(arg);
    }
  }

  return {
    command: positional[0] ?? "serve",
    port: port && Number.isInteger(port) ? port : undefined,
    token,
  };
}

function printHelp(): void {
  console.log(`${PACKAGE_NAME} (${BRAND_NAME}) — Zero-flag Browser DevTools MCP

Usage:
  ${PACKAGE_NAME} serve [--port 47923] [--token <secret>]   Start MCP stdio server + WS bridge (default)
  ${PACKAGE_NAME} init [--port 47923]                       Register devtools-byswift in Antigravity MCP config
  ${PACKAGE_NAME} doctor [--port 47923]                     Verify Node, config, extension dist, and live bridge
  ${PACKAGE_NAME} token                                     Show optional token status (zero-config by default)
  ${PACKAGE_NAME} help                                      Show this help message
`);
}

function resolveExtensionDistPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..", "extension", "dist");
}

function resolveSkillsSourcePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..", "..", "skills");
}

function installBundledSkills(): string[] {
  const srcRoot = resolveSkillsSourcePath();
  if (!fs.existsSync(srcRoot)) {
    return [];
  }
  const destRoot = path.join(os.homedir(), ".gemini", "config", "skills");
  fs.mkdirSync(destRoot, { recursive: true });

  const installed: string[] = [];
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const srcSkill = path.join(srcRoot, entry.name, "SKILL.md");
    if (!fs.existsSync(srcSkill)) continue;
    const destDir = path.join(destRoot, entry.name);
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(srcSkill, path.join(destDir, "SKILL.md"));
    installed.push(entry.name);
  }
  return installed;
}

function resolveCliPath(): string {
  return path.resolve(fileURLToPath(import.meta.url));
}

function runInit(portOverride?: number): number {
  loadOrCreateConfig({ port: portOverride });

  const candidates = [
    path.join(os.homedir(), ".gemini", "config", "mcp_config.json"),
    path.join(os.homedir(), ".gemini", "antigravity", "mcp_config.json"),
  ];
  const targetPath = candidates.find((p) => fs.existsSync(p)) ?? candidates[0]!;

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });

  let parsed: { mcpServers?: Record<string, unknown>; [key: string]: unknown } = {};
  if (fs.existsSync(targetPath)) {
    const raw = fs.readFileSync(targetPath, "utf8");
    if (raw.trim()) {
      parsed = JSON.parse(raw) as { mcpServers?: Record<string, unknown>; [key: string]: unknown };
    }
  }

  if (!parsed.mcpServers || typeof parsed.mcpServers !== "object") {
    parsed.mcpServers = {};
  }

  const args = [resolveCliPath(), "serve"];
  if (portOverride) {
    args.push("--port", String(portOverride));
  }

  parsed.mcpServers["devtools-byswift"] = {
    command: process.execPath,
    args,
  };

  fs.writeFileSync(targetPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
  const installedSkills = installBundledSkills();

  console.log(`${BRAND_NAME} DevTools MCP Initialized`);
  console.log(`- Registered 'devtools-byswift' in: ${targetPath}`);
  console.log(`- Command: ${process.execPath} ${args.join(" ")}`);
  console.log(`- Extension dist: ${resolveExtensionDistPath()}`);
  console.log(
    `- Bundled Skills (${installedSkills.length}): ${installedSkills.join(", ") || "none"}`
  );
  return 0;
}

async function runDoctor(portOverride?: number): Promise<number> {
  const config = loadOrCreateConfig({ port: portOverride });
  const extDist = resolveExtensionDistPath();
  const manifestExists = fs.existsSync(path.join(extDist, "manifest.json"));
  const majorNode = Number(process.versions.node.split(".")[0]);

  console.log(`${BRAND_NAME} DevTools MCP Doctor`);
  console.log(`- Package:          ${PACKAGE_NAME} (protocol v${PROTOCOL_VERSION})`);
  console.log(`- Node.js:          v${process.versions.node} ${majorNode >= 20 ? "[OK]" : "[WARN: >=20 recommended]"}`);
  console.log(`- Config File:      ${config.configPath} [OK]`);
  console.log(`- Bridge Endpoint:  ws://${config.host}:${config.port}`);
  console.log(
    `- Auth Mode:        ${
      config.authMode === "auto"
        ? "Zero-Config Auto-Connect (chrome-extension:// origin-locked)"
        : `Token Protected (code: ${getPairingCode(config.token!)})`
    }`
  );
  console.log(`- Extension Dist:   ${extDist} ${manifestExists ? "[OK]" : "[MISSING: run npm run build]"}`);

  try {
    const res = await fetch(`http://${config.host}:${config.port}/health`);
    if (res.ok) {
      const data = (await res.json()) as {
        extensionConnected?: boolean;
        extensionVersion?: string | null;
      };
      console.log(
        `- Live Bridge:      Running (${data.extensionConnected ? `Extension connected v${data.extensionVersion ?? "?"}` : "Waiting for extension"})`
      );
    } else {
      console.log(`- Live Bridge:      HTTP ${res.status}`);
    }
  } catch {
    console.log("- Live Bridge:      Not running (starts automatically when your MCP client runs `serve`)");
  }

  return manifestExists ? 0 : 1;
}

async function main(): Promise<void> {
  const { command, port, token } = parseFlags(process.argv.slice(2));

  if (command === "help") {
    printHelp();
    return;
  }

  if (command === "init") {
    process.exitCode = runInit(port);
    return;
  }

  if (command === "token") {
    const config = loadOrCreateConfig({ port, token });
    console.log(`${BRAND_NAME} DevTools MCP Auth Status`);
    console.log(`- Config Path:   ${config.configPath}`);
    console.log(`- Bridge URL:    ws://${config.host}:${config.port}`);
    if (config.token) {
      console.log(`- Auth Mode:     Token Protected`);
      console.log(`- Pairing Code:  ${getPairingCode(config.token)}`);
      console.log(`- Full Token:    ${config.token}`);
    } else {
      console.log(`- Auth Mode:     Zero-Config Auto-Connect (no token required)`);
    }
    return;
  }

  if (command === "doctor") {
    const code = await runDoctor(port);
    process.exitCode = code;
    return;
  }

  if (command === "serve") {
    await startMcpServer({ port, token });
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
