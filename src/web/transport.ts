import {
  redactPiiText,
  type ChunkMetaInput,
  type HeatmapBatchInput,
  type ReplayUtmTags,
} from "../core";

export const MAX_BEACON_BYTES = 60 * 1024;
const CIRCUIT_FAILURE_THRESHOLD = 5;
const CIRCUIT_BASE_COOLDOWN_MS = 30_000;
const CIRCUIT_MAX_COOLDOWN_MS = 120_000;
const RETRY_BASE_DELAY_MS = 400;
const MAX_TRANSIENT_RETRIES = 2;

const textEncoder =
  typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

interface CircuitState {
  consecutiveFailures: number;
  openUntilMs: number;
  tripCount: number;
}

const circuits = new Map<string, CircuitState>();

function getCircuit(base: string): CircuitState {
  let state = circuits.get(base);
  if (!state) {
    state = { consecutiveFailures: 0, openUntilMs: 0, tripCount: 0 };
    circuits.set(base, state);
  }
  return state;
}

export function isTransportCircuitOpen(apiBasePath: string): boolean {
  const base = apiBasePath.replace(/\/+$/, "");
  const state = circuits.get(base);
  if (!state) return false;
  return Date.now() < state.openUntilMs;
}

export function resetTransportCircuitBreaker(apiBasePath?: string): void {
  if (apiBasePath !== undefined) {
    circuits.delete(apiBasePath.replace(/\/+$/, ""));
  } else {
    circuits.clear();
  }
}

function recordTransportSuccess(base: string): void {
  const state = circuits.get(base);
  if (!state) return;
  state.consecutiveFailures = 0;
  state.openUntilMs = 0;
  state.tripCount = 0;
}

function recordTransportFailure(base: string): void {
  const state = getCircuit(base);
  state.consecutiveFailures += 1;
  if (state.consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
    state.tripCount += 1;
    const cooldown = Math.min(
      CIRCUIT_MAX_COOLDOWN_MS,
      CIRCUIT_BASE_COOLDOWN_MS * Math.pow(2, Math.min(state.tripCount - 1, 3))
    );
    state.openUntilMs = Date.now() + cooldown;
    state.consecutiveFailures = 0;
  }
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

function isCircuitTrippingStatus(status: number): boolean {
  return (
    status === 401 ||
    status === 403 ||
    status === 404 ||
    status === 408 ||
    status === 429 ||
    status >= 500
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, ms);
  });
}

function utf8ByteLength(str: string): number {
  if (textEncoder) return textEncoder.encode(str).byteLength;
  return str.length * 2;
}

function encodeBase64Url(jsonStr: string): string {
  const bytes = textEncoder
    ? textEncoder.encode(jsonStr)
    : Uint8Array.from(jsonStr, (c) => c.charCodeAt(0) & 0xff);
  if (typeof btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }
  const maybeBuffer = (
    globalThis as unknown as {
      Buffer?: { from(u: Uint8Array): { toString(enc: string): string } };
    }
  ).Buffer;
  if (maybeBuffer) {
    return maybeBuffer.from(bytes).toString("base64url");
  }
  return "";
}

function fitHeatmapPayloadForBeacon(
  payload: HeatmapBatchInput,
  initialJson: string
): { json: string; byteLength: number } {
  let byteLength = utf8ByteLength(initialJson);
  if (byteLength <= MAX_BEACON_BYTES || payload.events.length === 0) {
    return { json: initialJson, byteLength };
  }
  // Binary-search largest event prefix that fits safely under MAX_BEACON_BYTES
  let lo = 0;
  let hi = payload.events.length;
  let bestJson = initialJson;
  let bestBytes = byteLength;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const candidate = JSON.stringify({
      ...payload,
      events: payload.events.slice(0, mid),
    });
    const len = utf8ByteLength(candidate);
    if (len <= MAX_BEACON_BYTES) {
      bestJson = candidate;
      bestBytes = len;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return { json: bestJson, byteLength: bestBytes };
}

export function extractUtmTags(search: string): ReplayUtmTags {
  try {
    const params = new URLSearchParams(search || "");
    const pick = (k: string) => {
      const v = params.get(k)?.trim();
      return v ? redactPiiText(v).slice(0, 80) : null;
    };
    return {
      utmSource: pick("utm_source"),
      utmMedium: pick("utm_medium"),
      utmCampaign: pick("utm_campaign"),
      utmContent: pick("utm_content"),
      utmTerm: pick("utm_term"),
    };
  } catch {
    return {
      utmSource: null,
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      utmTerm: null,
    };
  }
}

function permitted(check?: () => boolean): boolean {
  try {
    return !check || Boolean(check());
  } catch {
    return false;
  }
}

async function fetchWithRetry(
  base: string,
  url: string,
  init: RequestInit,
  allowRetry: boolean,
  consentCheck?: () => boolean
): Promise<boolean> {
  if (typeof fetch !== "function") return false;
  if (isTransportCircuitOpen(base)) return false;

  const maxAttempts = allowRetry ? MAX_TRANSIENT_RETRIES + 1 : 1;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (!permitted(consentCheck)) return false;
    try {
      const res = await fetch(url, init);
      if (res.ok || res.status === 204) {
        recordTransportSuccess(base);
        return true;
      }
      if (isCircuitTrippingStatus(res.status)) {
        recordTransportFailure(base);
      }
      if (
        !allowRetry ||
        !isRetryableStatus(res.status) ||
        attempt === maxAttempts - 1 ||
        isTransportCircuitOpen(base)
      ) {
        return false;
      }
    } catch {
      recordTransportFailure(base);
      if (
        !allowRetry ||
        attempt === maxAttempts - 1 ||
        isTransportCircuitOpen(base)
      ) {
        return false;
      }
    }
    const delay = RETRY_BASE_DELAY_MS * Math.pow(2, attempt);
    await sleep(delay);
  }
  return false;
}

export function sendHeatmapBatch(
  apiBasePath: string,
  payload: HeatmapBatchInput,
  preferBeacon = false,
  consentCheck?: () => boolean
): void {
  const base = apiBasePath.replace(/\/+$/, "");
  if (!permitted(consentCheck) || isTransportCircuitOpen(base)) return;

  const url = `${base}/heatmap`;
  let json: string;
  try {
    json = JSON.stringify(payload);
  } catch {
    return;
  }

  let byteLength = utf8ByteLength(json);
  if (preferBeacon && byteLength > MAX_BEACON_BYTES) {
    const fitted = fitHeatmapPayloadForBeacon(payload, json);
    json = fitted.json;
    byteLength = fitted.byteLength;
  }

  const fitsBeacon = byteLength <= MAX_BEACON_BYTES;
  if (
    preferBeacon &&
    fitsBeacon &&
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    try {
      const ok = navigator.sendBeacon(
        url,
        new Blob([json], { type: "text/plain" })
      );
      if (ok) return;
    } catch {
      // Fall back to fetch
    }
  }

  void fetchWithRetry(
    base,
    url,
    {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: json,
      keepalive: fitsBeacon,
      credentials: "omit",
    },
    !preferBeacon,
    consentCheck
  ).catch(() => {});
}

export async function sendReplayChunk(
  apiBasePath: string,
  meta: ChunkMetaInput,
  compressed: Uint8Array,
  preferBeacon = false,
  consentCheck?: () => boolean
): Promise<boolean> {
  const base = apiBasePath.replace(/\/+$/, "");
  if (!permitted(consentCheck) || isTransportCircuitOpen(base)) return false;

  let encodedMeta: string;
  try {
    encodedMeta = encodeBase64Url(JSON.stringify(meta));
  } catch {
    return false;
  }
  const url = `${base}/chunk?m=${encodedMeta}`;
  const blob = new Blob([compressed as unknown as BlobPart], {
    type: "application/octet-stream",
  });
  const fitsBeacon = compressed.byteLength <= MAX_BEACON_BYTES;

  if (
    preferBeacon &&
    fitsBeacon &&
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    try {
      if (navigator.sendBeacon(url, blob)) return true;
    } catch {
      // Fall back to fetch
    }
  }

  return fetchWithRetry(
    base,
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: blob,
      keepalive: fitsBeacon,
      credentials: "omit",
    },
    !preferBeacon,
    consentCheck
  );
}
