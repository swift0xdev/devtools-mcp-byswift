import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT, type AuthMode } from "@byswift/devtools-protocol";

export interface RuntimeConfig {
  host: string;
  port: number;
  token?: string;
  authMode: AuthMode;
  configPath: string;
}

interface StoredConfigFile {
  port?: number;
  requireToken?: boolean;
  token?: string;
}

export function getConfigDir(): string {
  return path.join(os.homedir(), ".byswift", "devtools");
}

export function getConfigPath(): string {
  return path.join(getConfigDir(), "config.json");
}

export function getPairingCode(token: string): string {
  return token.slice(0, 6).toUpperCase();
}

export function loadOrCreateConfig(overrides?: { port?: number; token?: string }): RuntimeConfig {
  const configDir = getConfigDir();
  const configPath = getConfigPath();
  fs.mkdirSync(configDir, { recursive: true });

  let stored: StoredConfigFile = {};
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      stored = JSON.parse(raw) as StoredConfigFile;
    } catch {
      stored = {};
    }
  }

  let dirty = false;
  if (!stored.port || typeof stored.port !== "number") {
    stored.port = DEFAULT_BRIDGE_PORT;
    dirty = true;
  }
  if (typeof stored.requireToken !== "boolean") {
    stored.requireToken = false;
    // Strip legacy auto-generated token when requireToken wasn't explicitly enabled
    delete stored.token;
    dirty = true;
  }

  if (dirty || !fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, JSON.stringify(stored, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  const envPort = process.env.BYSWIFT_DEVTOOLS_PORT
    ? Number(process.env.BYSWIFT_DEVTOOLS_PORT)
    : undefined;
  const envToken = process.env.BYSWIFT_DEVTOOLS_TOKEN?.trim();

  const port =
    overrides?.port ??
    (envPort && Number.isInteger(envPort) && envPort > 0 && envPort < 65536 ? envPort : undefined) ??
    stored.port ??
    DEFAULT_BRIDGE_PORT;

  const explicitToken = overrides?.token?.trim() || envToken || undefined;
  const token =
    explicitToken ??
    (stored.requireToken && typeof stored.token === "string" && stored.token.trim()
      ? stored.token.trim()
      : undefined);

  return {
    host: DEFAULT_BRIDGE_HOST,
    port,
    token,
    authMode: token ? "token" : "auto",
    configPath,
  };
}
