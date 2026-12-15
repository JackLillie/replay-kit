import {
  SESSION_REPLAY_LIMITS,
  type ReplayUtmTags,
  type ViewportBucket,
} from "../core";
import { maskReplayInputValue } from "./selector";
import { isTransportCircuitOpen, sendReplayChunk } from "./transport";

const MAX_BUFFERED_EVENTS = 2_500;
const MAX_BUFFERED_RAW_BYTES = SESSION_REPLAY_LIMITS.maxChunkDecompressedBytes;

export interface VisitMetricsSnapshot {
  durationMs: number;
  maxScrollPct: number;
  clicks: number;
  rageClicks: number;
  deadClicks: number;
  ctaClicked: boolean;
  ctaLabel: string | null;
  furthestStage: string;
  lastPath: string;
}

export interface StartReplayRecorderOptions {
  apiBasePath: string;
  consentCheck?: () => boolean;
  sessionId: string;
  path: string;
  locale: string;
  buildId: string;
  deviceType: ViewportBucket;
  viewportW: number;
  viewportH: number;
  utm: ReplayUtmTags;
  initialSeq?: number;
  initialSentBytes?: number;
  blockClass?: string;
  blockSelector?: string;
  maskAllInputs?: boolean;
  maskTextSelector?: string;
  sanitizeEventUrl?: (href: string) => string;
  /**
   * When the visit started (epoch ms). Lets the dashboard line the recording up
   * with click and funnel events, which are timed from the start of the visit.
   */
  sessionStartedAtMs?: number;
  getMetrics: () => VisitMetricsSnapshot;
  onProgress?: (progress: { seq: number; sentBytes: number }) => void;
}

export interface ReplayRecorderHandle {
  stop: (flushFinal?: boolean) => void;
  flushNow: (isFinal?: boolean) => void;
  takeFullSnapshot: () => void;
}

function estimateEventBytes(event: unknown): number {
  if (!event || typeof event !== "object") return 64;
  const rec = event as { type?: number; data?: Record<string, unknown> };
  // Full DOM snapshots (type 2) are much larger than incremental events; measure accurately.
  if (rec.type === 2) {
    try {
      return JSON.stringify(event).length;
    } catch {
      return 32 * 1024;
    }
  }
  if (rec.type === 3 && rec.data) {
    // Mutations (source 0) can carry added DOM subtrees
    const source = (rec.data as { source?: number }).source;
    if (source === 0) {
      const adds = (rec.data as { adds?: unknown[] }).adds;
      if (Array.isArray(adds) && adds.length > 5) {
        try {
          return JSON.stringify(event).length;
        } catch {
          return adds.length * 256;
        }
      }
    }
  }
  return 180;
}

/**
 * Dynamically imports `rrweb` and `fflate` only when invoked for a sampled,
 * consented visit so zero replay bytes ship in the initial bundle.
 */
export async function startReplayRecorder(
  options: StartReplayRecorderOptions
): Promise<ReplayRecorderHandle> {
  const [{ record }, { gzipSync, strToU8 }] = await Promise.all([
    import("rrweb"),
    import("fflate"),
  ]);

  const permitted = () => {
    try {
      return !options.consentCheck || Boolean(options.consentCheck());
    } catch {
      return false;
    }
  };
  if (!permitted()) return { stop() {}, flushNow() {}, takeFullSnapshot() {} };
  let stopped = false;
  let seq = Math.max(0, options.initialSeq ?? 0);
  let sentBytes = Math.max(0, options.initialSentBytes ?? 0);
  let approxBytes = 0;
  let buffer: unknown[] = [];
  let flushTimer: ReturnType<typeof setInterval> | undefined;
  let inFlightCount = 0;

  const maskAllInputs = options.maskAllInputs ?? true;
  const isTouch =
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    ("ontouchstart" in window || (navigator.maxTouchPoints ?? 0) > 0);

  function buildMeta(chunkSeq: number) {
    const m = options.getMetrics();
    return {
      sessionId: options.sessionId,
      seq: chunkSeq,
      path: options.path,
      platform: "web" as const,
      locale: options.locale,
      buildId: options.buildId,
      utmSource: options.utm.utmSource,
      utmMedium: options.utm.utmMedium,
      utmCampaign: options.utm.utmCampaign,
      utmContent: options.utm.utmContent,
      utmTerm: options.utm.utmTerm,
      deviceType: options.deviceType,
      viewportW: options.viewportW,
      viewportH: options.viewportH,
      durationMs: m.durationMs,
      maxScrollPct: m.maxScrollPct,
      clickCount: m.clicks,
      rageClickCount: m.rageClicks,
      deadClickCount: m.deadClicks,
      ctaClicked: m.ctaClicked,
      ctaLabel: m.ctaLabel,
      furthestStage: m.furthestStage,
      lastPath: m.lastPath,
    };
  }

  function compressAndDispatch(batch: unknown[], isFinal: boolean): void {
    if (batch.length === 0) return;
    if (
      seq >= SESSION_REPLAY_LIMITS.maxChunksPerSession ||
      sentBytes >= SESSION_REPLAY_LIMITS.maxSessionCompressedBytes
    ) {
      stop(false);
      return;
    }

    let rawBytes: Uint8Array;
    try {
      rawBytes = strToU8(JSON.stringify(batch));
    } catch {
      return;
    }

    // If raw JSON exceeds server decompression limit, split in half before compressing.
    if (rawBytes.byteLength > SESSION_REPLAY_LIMITS.maxChunkDecompressedBytes) {
      if (batch.length <= 1) return;
      const mid = batch.length >>> 1;
      compressAndDispatch(batch.slice(0, mid), isFinal);
      compressAndDispatch(batch.slice(mid), isFinal);
      return;
    }

    let compressed: Uint8Array;
    try {
      compressed = gzipSync(rawBytes, { level: 6 });
    } catch {
      return;
    }

    if (compressed.byteLength === 0) return;
    if (compressed.byteLength > SESSION_REPLAY_LIMITS.maxChunkCompressedBytes) {
      if (batch.length <= 1) return;
      const mid = batch.length >>> 1;
      compressAndDispatch(batch.slice(0, mid), isFinal);
      compressAndDispatch(batch.slice(mid), isFinal);
      return;
    }

    if (sentBytes + compressed.byteLength > SESSION_REPLAY_LIMITS.maxSessionCompressedBytes) {
      stop(false);
      return;
    }

    const chunkSeq = seq;
    seq += 1;
    sentBytes += compressed.byteLength;
    try {
      options.onProgress?.({ seq, sentBytes });
    } catch {
      // Never break recorder on host progress callback error
    }

    const meta = buildMeta(chunkSeq);
    inFlightCount += 1;
    void sendReplayChunk(options.apiBasePath, meta, compressed, isFinal, options.consentCheck)
      .catch(() => false)
      .finally(() => {
        inFlightCount = Math.max(0, inFlightCount - 1);
      });
  }

  function flushNow(isFinal = false): void {
    if (buffer.length === 0) return;
    if (inFlightCount > 0 && !isFinal) return;
    if (isTransportCircuitOpen(options.apiBasePath)) {
      if (isFinal) {
        buffer = [];
        approxBytes = 0;
      }
      return;
    }
    if (
      seq >= SESSION_REPLAY_LIMITS.maxChunksPerSession ||
      sentBytes >= SESSION_REPLAY_LIMITS.maxSessionCompressedBytes
    ) {
      stop(false);
      return;
    }

    const batch = buffer;
    buffer = [];
    approxBytes = 0;
    compressAndDispatch(batch, isFinal);
  }

  function trimBufferIfOverCap(): void {
    if (
      buffer.length <= MAX_BUFFERED_EVENTS &&
      approxBytes <= MAX_BUFFERED_RAW_BYTES
    ) {
      return;
    }
    // Retain the most recent events within strict memory cap so long offline sessions never OOM.
    const dropCount = Math.max(1, Math.floor(buffer.length * 0.25));
    buffer.splice(0, dropCount);
    approxBytes = Math.min(approxBytes, Math.floor(MAX_BUFFERED_RAW_BYTES * 0.75));
  }

  const stopRecord = record({
    emit(event: unknown) {
      if (stopped || !permitted()) return;
      let out = event;
      if (options.sanitizeEventUrl && out && typeof out === "object") {
        const rec = out as { type?: number; data?: Record<string, unknown> };
        if (rec.type === 4 && rec.data && typeof rec.data.href === "string") {
          try {
            out = {
              ...rec,
              data: {
                ...rec.data,
                href: options.sanitizeEventUrl(rec.data.href),
              },
            };
          } catch {
            return; // Never fall back to the raw URL.
          }
        }
      }
      buffer.push(out);
      approxBytes += estimateEventBytes(out);
      if (approxBytes >= SESSION_REPLAY_LIMITS.clientFlushRawBytes) {
        flushNow(false);
      }
      trimBufferIfOverCap();
    },
    checkoutEveryNms: 60_000,
    inlineStylesheet: false,
    maskAllInputs,
    maskInputOptions: {
      password: true,
      email: true,
      tel: true,
      text: maskAllInputs,
      textarea: maskAllInputs,
      search: maskAllInputs,
    },
    maskInputFn: (text: string, element: HTMLElement | null) =>
      maskReplayInputValue(text, element, maskAllInputs),
    // Mask arbitrary text, including names that pattern-based PII filters cannot detect.
    maskTextFn: (text: string) => maskReplayInputValue(text, null, true),
    blockClass: options.blockClass ?? "rr-block",
    blockSelector: options.blockSelector ?? "[data-replay-block], .rr-block",
    maskTextSelector:
      options.maskTextSelector ??
      "[data-replay-mask], [data-sentry-mask], .rr-mask",
    sampling: {
      mousemove: isTouch ? false : 80,
      mouseInteraction: true,
      scroll: 200,
      media: 800,
      input: "last",
    },
  });

  if (typeof options.sessionStartedAtMs === "number") {
    try {
      // One custom event that says where this recording sits on the visit's clock.
      (record as unknown as {
        addCustomEvent?: (tag: string, payload: unknown) => void;
      }).addCustomEvent?.("rk-clock", {
        tMs: Math.max(0, Date.now() - options.sessionStartedAtMs),
      });
    } catch {
      // The recording still plays; only the event alignment falls back.
    }
  }


  flushTimer = globalThis.setInterval(() => {
    if (stopped) return;
    try {
      const m = options.getMetrics();
      if (m.durationMs >= SESSION_REPLAY_LIMITS.maxSessionDurationMs) {
        stop(true);
        return;
      }
    } catch {
      // Ignore metrics callback errors
    }
    flushNow(false);
  }, SESSION_REPLAY_LIMITS.clientFlushIntervalMs);
  (flushTimer as { unref?: () => void }).unref?.();

  function stop(flushFinal = true): void {
    if (stopped) return;
    stopped = true;
    if (flushTimer !== undefined) {
      globalThis.clearInterval(flushTimer);
      flushTimer = undefined;
    }
    try {
      stopRecord?.();
    } catch {
      // Ignore teardown edge cases
    }
    if (flushFinal) {
      flushNow(true);
    } else {
      buffer = [];
      approxBytes = 0;
    }
  }

  function takeFullSnapshot(): void {
    if (stopped) return;
    try {
      record.takeFullSnapshot();
    } catch {
      // Ignore
    }
  }

  return { stop, flushNow, takeFullSnapshot };
}
