const PROTECTED_SCHEMES = [
  "chrome://",
  "chrome-extension://",
  "brave://",
  "edge://",
  "vivaldi://",
  "arc://",
  "about:",
  "view-source:",
  "devtools://",
];

const PROTECTED_HOST_SUFFIXES = [
  "1password.com",
  "bitwarden.com",
  "lastpass.com",
  "dashlane.com",
  "chromewebstore.google.com",
  "chrome.google.com",
];

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
]);

export function isProtectedUrl(rawUrl?: string): boolean {
  if (!rawUrl) {
    return false;
  }
  const lower = rawUrl.toLowerCase();
  if (PROTECTED_SCHEMES.some((scheme) => lower.startsWith(scheme))) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return PROTECTED_HOST_SUFFIXES.some(
      (suffix) => host === suffix || host.endsWith(`.${suffix}`)
    );
  } catch {
    return false;
  }
}

export function redactHeaders(
  headers: Record<string, string>,
  enabled: boolean
): Record<string, string> {
  if (!enabled) {
    return { ...headers };
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (SENSITIVE_HEADER_KEYS.has(lower) || lower.includes("secret") || lower.includes("token")) {
      out[key] = "[REDACTED by bySwift policy]";
    } else if (/^bearer\s+[A-Za-z0-9\-._~+/]+=*$/i.test(value.trim())) {
      out[key] = "[REDACTED Bearer token]";
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function truncateText(
  value: string,
  maxChars: number
): { value: string; truncated: boolean; originalLength: number } {
  const originalLength = value.length;
  if (originalLength <= maxChars) {
    return { value, truncated: false, originalLength };
  }
  return {
    value: `${value.slice(0, maxChars)}\n... [truncated ${originalLength - maxChars} chars]`,
    truncated: true,
    originalLength,
  };
}

export function detectChromeMajorVersion(): number | null {
  const match = navigator.userAgent.match(/(?:Chrome|Chromium|Edg|Brave)\/(\d+)/);
  if (!match?.[1]) {
    return null;
  }
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
}

export function isUserScriptsAvailable(): boolean {
  try {
    const api = (chrome as unknown as { userScripts?: unknown }).userScripts;
    return Boolean(api);
  } catch {
    return false;
  }
}
