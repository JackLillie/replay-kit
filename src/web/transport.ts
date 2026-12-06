import type {
  ChunkMetaInput,
  HeatmapBatchInput,
  ReplayUtmTags,
} from "../core";

export const MAX_BEACON_BYTES = 60 * 1024;

function encodeBase64Url(jsonStr: string): string {
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function extractUtmTags(search: string): ReplayUtmTags {
  const params = new URLSearchParams(search);
  const pick = (k: string) => {
    const v = params.get(k)?.trim();
    return v ? v.slice(0, 80) : null;
  };
  return {
    utmSource: pick("utm_source"),
    utmMedium: pick("utm_medium"),
    utmCampaign: pick("utm_campaign"),
    utmContent: pick("utm_content"),
    utmTerm: pick("utm_term"),
  };
}

export function sendHeatmapBatch(
  apiBasePath: string,
  payload: HeatmapBatchInput,
  preferBeacon = false
): void {
  const base = apiBasePath.replace(/\/+$/, "");
  const url = `${base}/heatmap`;
  const json = JSON.stringify(payload);
  if (
    preferBeacon &&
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
  void fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: json,
    keepalive: true,
    credentials: "omit",
  }).catch(() => {});
}

export async function sendReplayChunk(
  apiBasePath: string,
  meta: ChunkMetaInput,
  compressed: Uint8Array,
  preferBeacon = false
): Promise<boolean> {
  const base = apiBasePath.replace(/\/+$/, "");
  const encodedMeta = encodeBase64Url(JSON.stringify(meta));
  const url = `${base}/chunk?m=${encodedMeta}`;
  const blob = new Blob([compressed as unknown as BlobPart], {
    type: "application/octet-stream",
  });

  if (
    preferBeacon &&
    compressed.byteLength <= MAX_BEACON_BYTES &&
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    try {
      if (navigator.sendBeacon(url, blob)) return true;
    } catch {
      // Fall back to fetch
    }
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: blob,
      keepalive: compressed.byteLength <= MAX_BEACON_BYTES,
      credentials: "omit",
    });
    return res.ok;
  } catch {
    return false;
  }
}
