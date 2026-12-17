const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
]);

export interface TruncationResult {
  value: string;
  truncated: boolean;
  originalLength: number;
}

export function truncateString(value: string, maxChars: number): TruncationResult {
  const originalLength = value.length;
  if (originalLength <= maxChars) {
    return { value, truncated: false, originalLength };
  }
  const omitted = originalLength - maxChars;
  return {
    value: `${value.slice(0, maxChars)}\n... [truncated ${omitted} chars]`,
    truncated: true,
    originalLength,
  };
}

export function redactHeaders(
  headers: Record<string, string>,
  enabled = true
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

export function toJsonToolResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

export function toErrorToolResult(message: string, hint?: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: hint ? `${message}\n\nHint: ${hint}` : message,
      },
    ],
  };
}
