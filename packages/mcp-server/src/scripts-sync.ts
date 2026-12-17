import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { UserScriptRecord } from "@byswift/devtools-protocol";

export function getScriptsSyncDir(): string {
  return path.join(os.homedir(), ".byswift", "devtools", "scripts");
}

export function formatTampermonkeyMirror(script: UserScriptRecord): string {
  const tmRunAt =
    script.runAt === "document_start"
      ? "document-start"
      : script.runAt === "document_end"
        ? "document-end"
        : "document-idle";

  const header = [
    "// ==UserScript==",
    `// @name         ${script.name}`,
    "// @namespace    https://byswift.dev/devtools",
    `// @version      0.${script.version}.0`,
    ...(script.description ? [`// @description  ${script.description}`] : []),
    ...script.matches.map((m) => `// @match        ${m}`),
    ...script.excludes.map((e) => `// @exclude      ${e}`),
    `// @run-at       ${tmRunAt}`,
    "// @grant        GM_addStyle",
    "// @grant        GM_getValue",
    "// @grant        GM_setValue",
    "// ==/UserScript==",
  ].join("\n");

  const blocks: string[] = [];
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
    blocks.push(
      `// bySwift Declarative Shield\n(() => {\n  const s = document.createElement('style');\n  s.textContent = ${JSON.stringify(cssParts.join("\n"))};\n  (document.head || document.documentElement)?.appendChild(s);\n})();`
    );
  }
  if (script.code.trim()) {
    const stripped = script.code
      .replace(/\/\/\s*==UserScript==[\s\S]*?\/\/\s*==\/UserScript==\s*/m, "")
      .trim();
    if (stripped) {
      blocks.push(stripped);
    }
  }

  return `${header}\n\n${blocks.join("\n\n")}\n`;
}

export function syncScriptToDisk(script: UserScriptRecord, baseDir = getScriptsSyncDir()): string {
  fs.mkdirSync(baseDir, { recursive: true });
  const safeId = script.id.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(baseDir, `${safeId}.user.js`);
  fs.writeFileSync(filePath, formatTampermonkeyMirror(script), "utf8");
  return filePath;
}

export function removeScriptFromDisk(id: string, baseDir = getScriptsSyncDir()): boolean {
  const safeId = id.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filePath = path.join(baseDir, `${safeId}.user.js`);
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
    return true;
  }
  return false;
}
