import {
  SESSION_REPLAY_LIMITS,
  redactPiiText,
  type ReplayUtmTags,
  type ViewportBucket,
} from "../core";
import { maskReplayInputValue } from "./selector";
import { sendReplayChunk } from "./transport";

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
  getMetrics: () => VisitMetricsSnapshot;
  onProgress?: (progress: { seq: number; sentBytes: number }) => void;
}

export interface ReplayRecorderHandle {
  stop: (flushFinal?: boolean) => void;
  flushNow: (isFinal?: boolean) => void;
  takeFullSnapshot: () => void;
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

  let stopped = false;
  let seq = Math.max(0, options.initialSeq ?? 0);
  let sentBytes = Math.max(0, options.initialSentBytes ?? 0);
  let approxBytes = 0;
  let buffer: unknown[] = [];
  let flushTimer: number | undefined;
  let flushing = false;

  const maskAllInputs = options.maskAllInputs ?? true;
  const isTouch =
    typeof window !== "undefined" &&
    ("ontouchstart" in window || navigator.maxTouchPoints > 0);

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

  function flushNow(isFinal = false): void {
    if (buffer.length === 0) return;
    if (flushing && !isFinal) return;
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
    const chunkSeq = seq;
    seq += 1;

    try {
      const json = JSON.stringify(batch);
      const compressed = gzipSync(strToU8(json), { level: 6 });
      if (
        compressed.byteLength === 0 ||
        compressed.byteLength > SESSION_REPLAY_LIMITS.maxChunkCompressedBytes
      ) {
        return;
      }
      sentBytes += compressed.byteLength;
      options.onProgress?.({ seq, sentBytes });

      const meta = buildMeta(chunkSeq);
      flushing = true;
      void sendReplayChunk(
        options.apiBasePath,
        meta,
        compressed,
        isFinal
      ).finally(() => {
        flushing = false;
      });
    } catch {
      flushing = false;
    }
  }

  const stopRecord = record({
    emit(event: unknown) {
      if (stopped) return;
      let out = event;
      if (options.sanitizeEventUrl && out && typeof out === "object") {
        const rec = out as { type?: number; data?: Record<string, unknown> };
        if (rec.type === 4 && rec.data && typeof rec.data.href === "string") {
          out = {
            ...rec,
            data: { ...rec.data, href: options.sanitizeEventUrl(rec.data.href) },
          };
        }
      }
      buffer.push(out);
      approxBytes += 180;
      if (approxBytes >= SESSION_REPLAY_LIMITS.clientFlushRawBytes) {
        flushNow(false);
      }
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
    maskTextFn: (text: string) => redactPiiText(text),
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

  flushTimer = window.setInterval(() => {
    if (stopped) return;
    const m = options.getMetrics();
    if (m.durationMs >= SESSION_REPLAY_LIMITS.maxSessionDurationMs) {
      stop(true);
      return;
    }
    flushNow(false);
  }, SESSION_REPLAY_LIMITS.clientFlushIntervalMs);

  function stop(flushFinal = true): void {
    if (stopped) return;
    stopped = true;
    if (flushTimer !== undefined) {
      window.clearInterval(flushTimer);
      flushTimer = undefined;
    }
    try {
      stopRecord?.();
    } catch {
      // Ignore teardown edge cases
    }
    if (flushFinal) flushNow(true);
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
