import type {
  UserScriptRecord,
  UserScriptRunAt,
  UserScriptWorld,
} from "@byswift/devtools-protocol";

export interface ParsedTampermonkeyScript {
  name?: string;
  description?: string;
  matches: string[];
  excludes: string[];
  runAt: UserScriptRunAt;
  world: UserScriptWorld;
  code: string;
}

function normalizeRunAt(raw?: string): UserScriptRunAt {
  const val = raw?.trim().toLowerCase();
  if (val === "document-start" || val === "document_start") {
    return "document_start";
  }
  if (val === "document-end" || val === "document_end") {
    return "document_end";
  }
  return "document_idle";
}

export function parseTampermonkeyHeader(source: string): ParsedTampermonkeyScript {
  const matchBlock = source.match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
  const matches: string[] = [];
  const excludes: string[] = [];
  let name: string | undefined;
  let description: string | undefined;
  let runAt: UserScriptRunAt = "document_start";
  let world: UserScriptWorld = "MAIN";

  if (matchBlock?.[1]) {
    const lines = matchBlock[1].split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^\s*\/\/\s*@([a-zA-Z0-9_-]+)\s+(.+?)\s*$/);
      if (!m) {
        continue;
      }
      const key = m[1]!.toLowerCase();
      const val = m[2]!.trim();
      if (key === "name") {
        name = val;
      } else if (key === "description") {
        description = val;
      } else if (key === "match" || key === "include") {
        matches.push(val);
      } else if (key === "exclude") {
        excludes.push(val);
      } else if (key === "run-at") {
        runAt = normalizeRunAt(val);
      } else if (key === "world" && val.toUpperCase() === "USER_SCRIPT") {
        world = "USER_SCRIPT";
      }
    }
  }

  return {
    name,
    description,
    matches,
    excludes,
    runAt,
    world,
    code: source,
  };
}

export function serializeTampermonkey(script: UserScriptRecord): string {
  const tmRunAt =
    script.runAt === "document_start"
      ? "document-start"
      : script.runAt === "document_end"
        ? "document-end"
        : "document-idle";

  const headerLines = [
    "// ==UserScript==",
    `// @name         ${script.name}`,
    `// @namespace    https://byswift.dev/devtools`,
    `// @version      0.${script.version}.0`,
  ];
  if (script.description) {
    headerLines.push(`// @description  ${script.description}`);
  }
  for (const m of script.matches) {
    headerLines.push(`// @match        ${m}`);
  }
  for (const ex of script.excludes) {
    headerLines.push(`// @exclude      ${ex}`);
  }
  headerLines.push(`// @run-at       ${tmRunAt}`);
  headerLines.push("// @grant        GM_addStyle");
  headerLines.push("// @grant        GM_getValue");
  headerLines.push("// @grant        GM_setValue");
  headerLines.push("// ==/UserScript==");

  const bodyParts: string[] = [];
  if (script.css?.trim() || script.removeSelectors.length > 0 || script.unlockScroll) {
    const cssParts: string[] = [];
    if (script.removeSelectors.length > 0) {
      cssParts.push(
        `${script.removeSelectors.join(", ")} { display: none !important; visibility: hidden !important; pointer-events: none !important; }`
      );
    }
    if (script.unlockScroll) {
      cssParts.push("html, body { overflow: auto !important; }");
    }
    if (script.css?.trim()) {
      cssParts.push(script.css.trim());
    }
    bodyParts.push(
      `// bySwift Declarative Shield\n(() => {\n  const s = document.createElement('style');\n  s.textContent = ${JSON.stringify(cssParts.join("\n"))};\n  (document.head || document.documentElement)?.appendChild(s);\n})();`
    );
  }
  if (script.code.trim()) {
    const stripped = script.code
      .replace(/\/\/\s*==UserScript==[\s\S]*?\/\/\s*==\/UserScript==\s*/m, "")
      .trim();
    if (stripped) {
      bodyParts.push(stripped);
    }
  }

  return `${headerLines.join("\n")}\n\n${bodyParts.join("\n\n")}\n`;
}

function escapeRegex(str: string): string {
  return str.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

function wildcardToRegex(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map(escapeRegex).join(".*")}$`, "i");
}

export function matchUrlPattern(pattern: string, rawUrl: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || !rawUrl) {
    return false;
  }
  if (trimmed === "<all_urls>") {
    return /^https?:\/\//i.test(rawUrl);
  }

  const parsedPattern = trimmed.match(/^(\*|https?|file):\/\/([^/]+)(\/.*)?$/i);
  if (!parsedPattern) {
    return wildcardToRegex(trimmed).test(rawUrl);
  }

  let targetUrl: URL;
  try {
    targetUrl = new URL(rawUrl);
  } catch {
    return false;
  }

  const pScheme = parsedPattern[1]!.toLowerCase();
  const pHost = parsedPattern[2]!.toLowerCase();
  const pPath = parsedPattern[3] ?? "/*";

  const targetScheme = targetUrl.protocol.replace(":", "").toLowerCase();
  if (pScheme === "*") {
    if (targetScheme !== "http" && targetScheme !== "https") {
      return false;
    }
  } else if (pScheme !== targetScheme) {
    return false;
  }

  const targetHost = targetUrl.hostname.toLowerCase();
  if (pHost !== "*") {
    if (pHost.startsWith("*.")) {
      const base = pHost.slice(2);
      if (targetHost !== base && !targetHost.endsWith(`.${base}`)) {
        return false;
      }
    } else if (pHost.includes("*")) {
      if (!wildcardToRegex(pHost).test(targetHost)) {
        return false;
      }
    } else if (targetHost !== pHost) {
      return false;
    }
  }

  const targetPathAndQuery = `${targetUrl.pathname}${targetUrl.search}`;
  return wildcardToRegex(pPath).test(targetPathAndQuery);
}

export function matchesScriptUrl(
  script: Pick<UserScriptRecord, "matches" | "excludes">,
  url: string
): boolean {
  if (!/^https?:\/\//i.test(url)) {
    return false;
  }
  const included = script.matches.some((pattern) => matchUrlPattern(pattern, url));
  if (!included) {
    return false;
  }
  const excluded = script.excludes.some((pattern) => matchUrlPattern(pattern, url));
  return !excluded;
}
