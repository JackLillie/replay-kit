import crypto from "node:crypto";

export type HeaderBag =
  | Headers
  | Record<string, string | string[] | undefined>;

export function getHeader(headers: HeaderBag, name: string): string | null {
  if (typeof (headers as Headers).get === "function") {
    const val = (headers as Headers).get(name);
    return val !== null && val !== undefined ? val : null;
  }
  const rec = headers as Record<string, string | string[] | undefined>;
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(rec)) {
    if (key.toLowerCase() === target) {
      if (Array.isArray(val)) return val[0] ?? null;
      return typeof val === "string" ? val : null;
    }
  }
  return null;
}

/** Extract a static API key from `x-api-key` or `Authorization: Bearer <key>`. */
export function extractApiKey(headers: HeaderBag): string | null {
  const xKey = getHeader(headers, "x-api-key");
  if (xKey && xKey.trim()) return xKey.trim();
  const auth = getHeader(headers, "authorization");
  if (auth && /^Bearer\s+/i.test(auth)) {
    const token = auth.replace(/^Bearer\s+/i, "").trim();
    if (token) return token;
  }
  return null;
}

export type StaticKeyVerificationResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; reason: string };

/**
 * Timing-safe verification against a static API key (never OAuth).
 * Fails closed with `503` if the expected key is unset/empty, `401` if
 * missing or mismatched.
 */
export function verifyStaticApiKey(
  provided: string | null,
  expected: string | null | undefined,
  envKeyName = "INTERNAL_REPLAYS_MCP_KEY"
): StaticKeyVerificationResult {
  const trimmedExpected = expected?.trim() ?? "";
  if (!trimmedExpected) {
    return {
      ok: false,
      status: 503,
      reason: `${envKeyName} is not configured on this server.`,
    };
  }
  if (!provided || !provided.trim()) {
    return {
      ok: false,
      status: 401,
      reason: `Missing API key. Send Authorization: Bearer <${envKeyName}> or x-api-key header.`,
    };
  }
  const a = Buffer.from(provided.trim(), "utf8");
  const b = Buffer.from(trimmedExpected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 401, reason: "Invalid API key." };
  }
  return { ok: true };
}
