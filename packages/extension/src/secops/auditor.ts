import type {
  DecodedJwtSummary,
  ScriptSourceInfo,
  SecurityAuditReport,
  SecurityFinding,
} from "@byswift/devtools-protocol";

export interface CapturedCorsCandidate {
  url: string;
  requestHeaders: Record<string, string>;
  responseHeaders: Record<string, string>;
}

export interface CookieAuditInput {
  name: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: string;
  domain: string;
}

export interface SecretScanBlob {
  source: string;
  content: string;
}

const SECRET_PATTERNS: Array<{ label: string; severity: "high" | "medium"; regex: RegExp }> = [
  { label: "AWS Access Key ID", severity: "high", regex: /\b(AKIA[0-9A-Z]{16})\b/g },
  { label: "Google API Key", severity: "medium", regex: /\b(AIza[0-9A-Za-z_-]{35})\b/g },
  { label: "Stripe Live Secret Key", severity: "high", regex: /\b(sk_live_[0-9A-Za-z]{20,})\b/g },
  { label: "GitHub Classic Token", severity: "high", regex: /\b(ghp_[0-9A-Za-z]{30,})\b/g },
  {
    label: "GitHub Fine-Grained Token",
    severity: "high",
    regex: /\b(github_pat_[0-9A-Za-z_]{30,})\b/g,
  },
  { label: "Slack Token", severity: "high", regex: /\b(xox[baprs]-[0-9A-Za-z-]{10,})\b/g },
  {
    label: "PEM Private Key Header",
    severity: "high",
    regex: /(-----BEGIN (?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----)/g,
  },
];

function maskLiteral(raw: string): string {
  if (raw.length <= 10) {
    return `${raw.slice(0, 2)}****`;
  }
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}

function getHeaderCaseInsensitive(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) {
      return v;
    }
  }
  return undefined;
}

export function auditHeadersAndCsp(
  url: string,
  responseHeaders: Record<string, string>
): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const isHttps = url.toLowerCase().startsWith("https://");

  const csp = getHeaderCaseInsensitive(responseHeaders, "content-security-policy");
  if (!csp) {
    findings.push({
      severity: "medium",
      category: "csp",
      title: "Missing Content-Security-Policy (CSP) header",
      detail: "Document response does not enforce a Content-Security-Policy.",
      remediation:
        "Define a strict Content-Security-Policy with nonce/hash script-src and frame-ancestors.",
    });
  } else {
    const lowerCsp = csp.toLowerCase();
    if (lowerCsp.includes("'unsafe-inline'") && lowerCsp.includes("script-src")) {
      findings.push({
        severity: "medium",
        category: "csp",
        title: "CSP permits 'unsafe-inline' in script-src",
        detail: "Inline script execution is allowed, weakening XSS defense-in-depth.",
        evidence: csp.slice(0, 180),
        remediation: "Replace 'unsafe-inline' with cryptographic nonces or SHA-256 hashes.",
      });
    }
    if (lowerCsp.includes("'unsafe-eval'")) {
      findings.push({
        severity: "medium",
        category: "csp",
        title: "CSP permits 'unsafe-eval'",
        detail: "Dynamic string evaluation (eval/Function) is permitted by CSP.",
        evidence: csp.slice(0, 180),
        remediation: "Remove 'unsafe-eval' from script-src.",
      });
    }
    if (!lowerCsp.includes("frame-ancestors")) {
      findings.push({
        severity: "low",
        category: "csp",
        title: "CSP missing frame-ancestors directive",
        detail: "Framing protection relies solely on legacy X-Frame-Options if present.",
        remediation: "Add frame-ancestors 'none' or 'self' to Content-Security-Policy.",
      });
    }
  }

  if (isHttps && !getHeaderCaseInsensitive(responseHeaders, "strict-transport-security")) {
    findings.push({
      severity: "medium",
      category: "headers",
      title: "Missing Strict-Transport-Security (HSTS)",
      detail: "HTTPS document does not advertise HSTS.",
      remediation: "Set Strict-Transport-Security: max-age=31536000; includeSubDomains.",
    });
  }

  const xfo = getHeaderCaseInsensitive(responseHeaders, "x-frame-options");
  if (!xfo && (!csp || !csp.toLowerCase().includes("frame-ancestors"))) {
    findings.push({
      severity: "medium",
      category: "headers",
      title: "Missing Clickjacking Protection (X-Frame-Options / frame-ancestors)",
      detail: "Neither X-Frame-Options nor CSP frame-ancestors is set.",
      remediation: "Set X-Frame-Options: DENY (or SAMEORIGIN) and CSP frame-ancestors.",
    });
  }

  const xcto = getHeaderCaseInsensitive(responseHeaders, "x-content-type-options");
  if (!xcto || xcto.toLowerCase() !== "nosniff") {
    findings.push({
      severity: "low",
      category: "headers",
      title: "Missing X-Content-Type-Options: nosniff",
      detail: "Browsers may MIME-sniff responses away from declared Content-Type.",
      remediation: "Set X-Content-Type-Options: nosniff on responses.",
    });
  }

  if (!getHeaderCaseInsensitive(responseHeaders, "referrer-policy")) {
    findings.push({
      severity: "info",
      category: "headers",
      title: "Missing Referrer-Policy header",
      detail: "Explicit Referrer-Policy is not set on document response.",
      remediation: "Set Referrer-Policy: strict-origin-when-cross-origin.",
    });
  }

  if (!getHeaderCaseInsensitive(responseHeaders, "permissions-policy")) {
    findings.push({
      severity: "info",
      category: "headers",
      title: "Missing Permissions-Policy header",
      detail: "Browser feature delegation policy (camera/mic/geolocation) is not explicitly restricted.",
      remediation: "Add a restrictive Permissions-Policy header.",
    });
  }

  if (!getHeaderCaseInsensitive(responseHeaders, "cross-origin-opener-policy")) {
    findings.push({
      severity: "info",
      category: "headers",
      title: "Missing Cross-Origin-Opener-Policy (COOP)",
      detail: "COOP header not present on top-level document.",
      remediation: "Consider Cross-Origin-Opener-Policy: same-origin where compatible.",
    });
  }

  return findings;
}

export function auditCorsEntries(candidates: CapturedCorsCandidate[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();

  for (const item of candidates) {
    const acao = getHeaderCaseInsensitive(item.responseHeaders, "access-control-allow-origin");
    const acac = getHeaderCaseInsensitive(item.responseHeaders, "access-control-allow-credentials");
    const reqOrigin = getHeaderCaseInsensitive(item.requestHeaders, "origin");

    if (!acao) {
      continue;
    }

    const credTrue = acac?.toLowerCase() === "true";
    if (acao.trim() === "*" && credTrue) {
      const key = `wildcard-cred:${item.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          severity: "high",
          category: "cors",
          title: "Wildcard CORS combined with Allow-Credentials: true",
          detail: `Endpoint ${item.url} sets ACAO: * alongside ACAC: true.`,
          evidence: `ACAO=${acao}, ACAC=${acac}`,
          remediation: "Allowlist explicit trusted origins instead of wildcard.",
        });
      }
    } else if (reqOrigin && acao.trim() === reqOrigin && credTrue) {
      const key = `reflect-cred:${item.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          severity: "medium",
          category: "cors",
          title: "Dynamic Origin Reflection with Credentials",
          detail: `Endpoint ${item.url} reflects Origin header with ACAC: true (verify origin allowlist).`,
          evidence: `Origin=${reqOrigin} -> ACAO=${acao}`,
          remediation: "Validate Origin strictly against a static server-side allowlist.",
        });
      }
    } else if (acao.trim() === "null" && credTrue) {
      const key = `null-cred:${item.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        findings.push({
          severity: "high",
          category: "cors",
          title: "CORS allows 'null' origin with credentials",
          detail: `Endpoint ${item.url} trusts Origin: null with ACAC: true.`,
          remediation: "Never allowlist 'null' origin with credentials enabled.",
        });
      }
    }
  }

  return findings;
}

export function auditCookies(url: string, cookies: CookieAuditInput[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const isHttps = url.toLowerCase().startsWith("https://");
  const authLike = /sess|sid|auth|token|jwt|login|uid|csrf/i;

  for (const c of cookies) {
    const looksSensitive = authLike.test(c.name);
    if (isHttps && !c.secure && looksSensitive) {
      findings.push({
        severity: "high",
        category: "cookies",
        title: `Sensitive cookie '${c.name}' missing Secure flag`,
        detail: `Cookie on ${c.domain} may be transmitted over plaintext HTTP.`,
        remediation: "Set Secure attribute on all authentication/session cookies.",
      });
    }
    if (!c.httpOnly && looksSensitive && !/csrf|xsrf/i.test(c.name)) {
      findings.push({
        severity: "medium",
        category: "cookies",
        title: `Session/auth cookie '${c.name}' missing HttpOnly flag`,
        detail: `Cookie '${c.name}' is readable via document.cookie in JavaScript.`,
        remediation: "Mark session/auth cookies as HttpOnly so scripts cannot exfiltrate them.",
      });
    }
    if (c.sameSite === "no_restriction" && !c.secure) {
      findings.push({
        severity: "medium",
        category: "cookies",
        title: `Cookie '${c.name}' sets SameSite=None without Secure`,
        detail: "Browsers reject or weaken SameSite=None cookies lacking Secure.",
        remediation: "Require Secure whenever SameSite=None is used.",
      });
    }
  }

  return findings;
}

export function scanClientSecrets(blobs: SecretScanBlob[]): SecurityFinding[] {
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();

  for (const blob of blobs) {
    if (!blob.content) {
      continue;
    }
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      const match = pat.regex.exec(blob.content);
      if (!match?.[1]) {
        continue;
      }
      const masked = maskLiteral(match[1]);
      const dedupeKey = `${pat.label}:${masked}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);
      findings.push({
        severity: pat.severity,
        category: "secrets",
        title: `Potential ${pat.label} exposed in client context`,
        detail: `Matched ${pat.label} pattern in ${blob.source}.`,
        evidence: masked,
        remediation:
          "Verify whether this key is intentionally public; move privileged secrets server-side and rotate if leaked.",
      });
    }
  }

  return findings;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
    const bin = atob(normalized + pad);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const text = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function decodeJwtsPassive(blobs: SecretScanBlob[]): {
  jwts: DecodedJwtSummary[];
  findings: SecurityFinding[];
} {
  const jwts: DecodedJwtSummary[] = [];
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();
  const jwtRegex = /\b(eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*)\b/g;

  for (const blob of blobs) {
    jwtRegex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = jwtRegex.exec(blob.content)) !== null && jwts.length < 15) {
      const full = m[1]!;
      const parts = full.split(".");
      if (parts.length !== 3) {
        continue;
      }
      const header = decodeBase64UrlJson(parts[0]!);
      const payload = decodeBase64UrlJson(parts[1]!);
      if (!header || !payload) {
        continue;
      }
      const dedupeKey = `${parts[0]}.${parts[1]}`;
      if (seen.has(dedupeKey)) {
        continue;
      }
      seen.add(dedupeKey);

      const exp = typeof payload.exp === "number" ? payload.exp : undefined;
      const expired = exp !== undefined ? exp * 1000 < Date.now() : undefined;

      jwts.push({
        source: blob.source,
        header,
        payload,
        expired,
      });

      if (String(header.alg ?? "").toLowerCase() === "none") {
        findings.push({
          severity: "critical",
          category: "jwt",
          title: "Unsigned JWT (alg: none) detected",
          detail: `JWT in ${blob.source} specifies alg="none".`,
          remediation: "Enforce strong asymmetric/HMAC signature algorithms server-side.",
        });
      }
    }
  }

  return { jwts, findings };
}

export function extractEndpointsFromJs(code: string, scriptUrl: string): Array<{
  endpoint: string;
  source: string;
}> {
  const results = new Map<string, string>();
  const pathRegex = /["'`]((?:https?:\/\/[A-Za-z0-9.-]+(?::\d+)?)?\/(?:api|v[1-9]\d*|graphql|rest|auth|oauth|admin|internal)\/[A-Za-z0-9_./{}:?=&%-]{1,120})["'`]/gi;

  let m: RegExpExecArray | null;
  while ((m = pathRegex.exec(code)) !== null && results.size < 200) {
    const ep = m[1]!;
    if (!results.has(ep)) {
      results.set(ep, scriptUrl || "<inline>");
    }
  }

  return Array.from(results.entries()).map(([endpoint, source]) => ({ endpoint, source }));
}

export function buildSecurityAuditReport(params: {
  tabId: number;
  url: string;
  findings: SecurityFinding[];
  sourceMapsFound: string[];
  scripts: ScriptSourceInfo[];
  jwtsDecoded: DecodedJwtSummary[];
  cookiesAudited: number;
  headersAudited: boolean;
}): SecurityAuditReport {
  const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  let penalty = 0;

  for (const f of params.findings) {
    counts[f.severity]++;
    if (f.severity === "critical") penalty += 25;
    else if (f.severity === "high") penalty += 15;
    else if (f.severity === "medium") penalty += 8;
    else if (f.severity === "low") penalty += 3;
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  return {
    tabId: params.tabId,
    url: params.url,
    timestamp: Date.now(),
    score,
    counts,
    findings: params.findings,
    sourceMapsFound: params.sourceMapsFound,
    jwtsDecoded: params.jwtsDecoded,
    cookiesAudited: params.cookiesAudited,
    headersAudited: params.headersAudited,
  };
}
