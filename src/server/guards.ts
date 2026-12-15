import { gunzipSync } from "node:zlib";
import {
  SESSION_REPLAY_LIMITS,
  NATIVE_REPLAY_PLATFORMS,
  type ReplayPlatform,
  detectInAppBrowser,
  isAutomationBrandHeader,
  isAutomationUserAgent,
  isPrefetchPurpose,
  parseCountryCode,
  validateRrwebEventArray,
  type ReplayInAppBrowser,
} from "../core";
import { getHeader, timingSafeCompareStrings, type HeaderBag } from "./auth";

const MAX_CHUNK_META_RAW_LEN = 8192;
const allowedOriginCache = new WeakMap<readonly string[], ReadonlySet<string>>();

function getNormalizedOriginSet(
  allowedOrigins: readonly string[]
): ReadonlySet<string> {
  const cached = allowedOriginCache.get(allowedOrigins);
  if (cached) return cached;
  const set = new Set<string>();
  for (let i = 0; i < allowedOrigins.length; i++) {
    try {
      const origin = new URL(allowedOrigins[i]).origin;
      if (origin && origin !== "null") set.add(origin);
    } catch {
      // Skip invalid origin entries
    }
  }
  allowedOriginCache.set(allowedOrigins, set);
  return set;
}

export interface OriginGuardOptions {
  allowedOrigins: readonly string[];
  /** Allow native clients that omit browser Origin headers. */
  allowNativeClients?: boolean;
  /** Optional static client key checked on `x-replay-client-key` for native clients. */
  mobileClientKey?: string | null;
}

function replayRequestPlatform(headers: HeaderBag): string {
  return getHeader(headers, "x-replay-platform")?.trim().toLowerCase() || "web";
}

/** Check after parsing so a native header cannot authorize a browser payload or vice versa. */
export function matchesReplayPlatform(headers: HeaderBag, platform: ReplayPlatform): boolean {
  return replayRequestPlatform(headers) === platform;
}

export function isAllowedReplayOrigin(
  headers: HeaderBag,
  options: OriginGuardOptions
): boolean {
  const origin = getHeader(headers, "origin");
  const referer = getHeader(headers, "referer");
  const candidate = origin || referer;

  const platform = replayRequestPlatform(headers);
  if (platform !== "web") {
    if (!options.allowNativeClients || !NATIVE_REPLAY_PLATFORMS.some((os) => os === platform)) {
      return false;
    }
    const expectedMobileKey = options.mobileClientKey?.trim();
    if (expectedMobileKey) {
      const provided = (getHeader(headers, "x-replay-client-key") ?? "").trim();
      if (!provided || !timingSafeCompareStrings(provided, expectedMobileKey)) {
        return false;
      }
    }
    if (!candidate) return true;
  }
  if (!candidate) return false;

  try {
    const parsedOrigin = new URL(candidate).origin;
    if (!parsedOrigin || parsedOrigin === "null") return false;
    return getNormalizedOriginSet(options.allowedOrigins).has(parsedOrigin);
  } catch {
    return false;
  }
}

export function isBotOrPrefetchHeaders(headers: HeaderBag): boolean {
  const ua = getHeader(headers, "user-agent") ?? "";
  if (isAutomationUserAgent(ua)) return true;

  const secChUa = getHeader(headers, "sec-ch-ua") ?? "";
  if (isAutomationBrandHeader(secChUa)) return true;

  const purpose = [
    getHeader(headers, "purpose") ?? "",
    getHeader(headers, "sec-purpose") ?? "",
    getHeader(headers, "x-purpose") ?? "",
  ].join(" ");
  if (isPrefetchPurpose(purpose)) return true;

  return false;
}

export function extractCountryCode(headers: HeaderBag): string | null {
  const raw =
    getHeader(headers, "cf-ipcountry") ??
    getHeader(headers, "x-vercel-ip-country") ??
    getHeader(headers, "cloudfront-viewer-country");
  return parseCountryCode(raw);
}

export function extractInAppBrowser(headers: HeaderBag): ReplayInAppBrowser | null {
  return detectInAppBrowser(getHeader(headers, "user-agent") ?? "");
}

export function decodeChunkMeta(
  headers: HeaderBag,
  queryParamM?: string | null
): unknown {
  const headerRaw = getHeader(headers, "x-replay-meta");
  if (headerRaw && headerRaw.length <= MAX_CHUNK_META_RAW_LEN && headerRaw.trim()) {
    const trimmed = headerRaw.trim();
    try {
      return JSON.parse(Buffer.from(trimmed, "base64url").toString("utf8"));
    } catch {
      try {
        return JSON.parse(trimmed);
      } catch {
        return null;
      }
    }
  }
  if (
    queryParamM &&
    queryParamM.length <= MAX_CHUNK_META_RAW_LEN &&
    queryParamM.trim()
  ) {
    try {
      return JSON.parse(
        Buffer.from(queryParamM.trim(), "base64url").toString("utf8")
      );
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Safely validate a gzipped rrweb chunk buffer against gzip bombs, oversized
 * payloads, and malformed JSON.
 */
export function validateGzippedRrwebChunk(
  compressed: Buffer | Uint8Array
):
  | { ok: true; decompressedBytes: number; eventCount: number }
  | { ok: false; reason: string } {
  const buf = Buffer.isBuffer(compressed)
    ? compressed
    : Buffer.from(compressed);
  if (buf.length === 0) return { ok: false, reason: "empty_chunk" };
  if (buf.length > SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
    return { ok: false, reason: "compressed_too_large" };
  }
  if (buf.length < 2 || buf[0] !== 0x1f || buf[1] !== 0x8b) {
    return { ok: false, reason: "not_gzip" };
  }

  let raw: Buffer;
  try {
    raw = gunzipSync(buf, {
      maxOutputLength: SESSION_REPLAY_LIMITS.maxChunkDecompressedBytes,
    });
  } catch {
    return { ok: false, reason: "gunzip_failed_or_too_large" };
  }

  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    const arrCheck = validateRrwebEventArray(parsed);
    if (!arrCheck.ok) return arrCheck;
    return {
      ok: true,
      decompressedBytes: raw.length,
      eventCount: arrCheck.eventCount,
    };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}
