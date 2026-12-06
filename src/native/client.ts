import {
  DEFAULT_FUNNEL_STAGES,
  SESSION_REPLAY_LIMITS,
  maxFunnelStage,
  redactPiiText,
  viewportBucketForWidth,
  type HeatmapBatchInput,
  type HeatmapEventItemInput,
  type ReplayPlatform,
  type ReplayUtmTags,
  type ViewportBucket,
} from "../core";

export interface AsyncKeyValueStorage {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export interface NativeReplayConfig {
  /** Base URL for ingest endpoints (e.g. "https://api.example.com/api/replays"). */
  apiBaseUrl: string;
  /** Mobile OS platform. */
  platform: Extract<ReplayPlatform, "ios" | "android">;
  /** App version or build string (e.g. "1.4.2"). */
  buildId?: string;
  /** Ordered funnel stage names. */
  funnelStages?: readonly string[];
  /** Stages that trigger an immediate flush (e.g. ["checkout", "paid"]). */
  flushImmediateStages?: readonly string[];
  /** Optional static header key sent as `x-replay-client-key`. */
  clientKey?: string;
  /** Optional consent predicate; events are dropped when returning false. */
  consentCheck?: () => boolean;
  /** Optional AsyncStorage / MMKV compatible store for offline retry queue. */
  storage?: AsyncKeyValueStorage;
  /** Storage key for persisted offline queue (default "rk_native_queue_v1"). */
  queueStorageKey?: string;
  /** Maximum queued offline batches retained (default 25). */
  maxOfflineQueue?: number;
  /** Periodic flush interval in ms (default 15000; 0 disables timer). */
  flushIntervalMs?: number;
  /** Optional custom fetch implementation (useful in tests). */
  fetchImpl?: typeof fetch;
}

export interface NativeSessionStartOptions {
  screen: string;
  viewportW: number;
  viewportH: number;
  locale?: string | null;
  variant?: string | null;
  utm?: Partial<ReplayUtmTags>;
  initialStage?: string;
}

export interface NativeTapOptions {
  /** Tap X coordinate in screen density-independent points. */
  x: number;
  /** Tap Y coordinate in screen density-independent points. */
  y: number;
  /** Current screen width in points. */
  screenWidth: number;
  /** Current screen height in points. */
  screenHeight: number;
  /** Optional stable element identifier (e.g. "paywall-cta"). */
  targetKey?: string | null;
  /** Optional section or screen region identifier. */
  sectionKey?: string | null;
  /** Set false if the tapped area is non-interactive (counts as dead_click). */
  interactive?: boolean;
  /** Optional CTA label if the tap triggered a call-to-action. */
  ctaLabel?: string | null;
}

interface InternalNativeSession {
  sessionId: string;
  entryPath: string;
  locale: string | null;
  variant: string | null;
  utm: ReplayUtmTags;
  deviceType: ViewportBucket;
  viewportW: number;
  viewportH: number;
  startedAtMs: number;
  maxScrollPct: number;
  clicks: number;
  rageClicks: number;
  deadClicks: number;
  ctaClicked: boolean;
  ctaLabel: string | null;
  furthestStage: string;
  lastPath: string;
}

function normalizeScreenPath(screen: string): string {
  const clean = redactPiiText(screen.trim()).replace(/\s+/g, "_");
  if (!clean) return "screen:Home";
  if (clean.startsWith("/") || clean.startsWith("screen:")) {
    return clean.slice(0, 140);
  }
  return `screen:${clean}`.slice(0, 140);
}

function generateNativeSessionId(): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (g.crypto && typeof g.crypto.randomUUID === "function") {
    return g.crypto.randomUUID().replace(/-/g, "");
  }
  return `rn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Pure TypeScript React Native (iOS & Android) replay/heatmap/funnel client.
 * Zero native-module dependencies — works in Expo managed workflow and bare RN.
 */
export class NativeReplayClient {
  private readonly config: Required<
    Pick<
      NativeReplayConfig,
      | "apiBaseUrl"
      | "platform"
      | "buildId"
      | "queueStorageKey"
      | "maxOfflineQueue"
      | "flushIntervalMs"
    >
  > & {
    funnelStages: readonly string[];
    flushImmediateStages: ReadonlySet<string>;
    clientKey?: string;
    consentCheck?: () => boolean;
    storage?: AsyncKeyValueStorage;
    fetchImpl: typeof fetch;
  };

  private session: InternalNativeSession | null = null;
  private pendingEvents: HeatmapEventItemInput[] = [];
  private offlineQueue: HeatmapBatchInput[] = [];
  private recentTaps: Array<{ x: number; y: number; ts: number }> = [];
  private emittedCount = 0;
  private flushing = false;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private hydrated = false;

  constructor(config: NativeReplayConfig) {
    this.config = {
      apiBaseUrl: config.apiBaseUrl.replace(/\/+$/, ""),
      platform: config.platform,
      buildId: config.buildId ?? `${config.platform}-app`,
      funnelStages:
        config.funnelStages && config.funnelStages.length > 0
          ? config.funnelStages
          : DEFAULT_FUNNEL_STAGES,
      flushImmediateStages: new Set(
        config.flushImmediateStages ?? ["checkout", "paid"]
      ),
      clientKey: config.clientKey,
      consentCheck: config.consentCheck,
      storage: config.storage,
      queueStorageKey: config.queueStorageKey ?? "rk_native_queue_v1",
      maxOfflineQueue: config.maxOfflineQueue ?? 25,
      flushIntervalMs:
        config.flushIntervalMs ?? SESSION_REPLAY_LIMITS.heatmapFlushIntervalMs,
      fetchImpl: config.fetchImpl ?? globalThis.fetch,
    };
  }

  private isConsented(): boolean {
    if (!this.config.consentCheck) return true;
    try {
      return Boolean(this.config.consentCheck());
    } catch {
      return false;
    }
  }

  private async hydrateQueue(): Promise<void> {
    if (this.hydrated || !this.config.storage) {
      this.hydrated = true;
      return;
    }
    this.hydrated = true;
    try {
      const raw = await this.config.storage.getItem(this.config.queueStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.offlineQueue = [
            ...parsed.slice(-this.config.maxOfflineQueue),
            ...this.offlineQueue,
          ].slice(-this.config.maxOfflineQueue);
        }
      }
    } catch {
      // Ignore corrupt storage
    }
  }

  private async persistQueue(): Promise<void> {
    if (!this.config.storage) return;
    try {
      if (this.offlineQueue.length === 0) {
        await this.config.storage.removeItem(this.config.queueStorageKey);
      } else {
        await this.config.storage.setItem(
          this.config.queueStorageKey,
          JSON.stringify(this.offlineQueue.slice(-this.config.maxOfflineQueue))
        );
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  getSessionId(): string | null {
    return this.session?.sessionId ?? null;
  }

  getQueuedBatchCount(): number {
    return this.offlineQueue.length;
  }

  startSession(options: NativeSessionStartOptions): string | null {
    if (!this.isConsented()) return null;
    const vw = Math.max(200, Math.round(options.viewportW));
    const vh = Math.max(200, Math.round(options.viewportH));
    const entryPath = normalizeScreenPath(options.screen);
    const initialStage =
      options.initialStage &&
      this.config.funnelStages.includes(options.initialStage)
        ? options.initialStage
        : this.config.funnelStages[0];

    this.session = {
      sessionId: generateNativeSessionId(),
      entryPath,
      locale: options.locale?.trim().slice(0, 16) ?? null,
      variant: options.variant?.trim().slice(0, 64) ?? null,
      utm: {
        utmSource: options.utm?.utmSource?.slice(0, 80) ?? null,
        utmMedium: options.utm?.utmMedium?.slice(0, 80) ?? null,
        utmCampaign: options.utm?.utmCampaign?.slice(0, 80) ?? null,
        utmContent: options.utm?.utmContent?.slice(0, 80) ?? null,
        utmTerm: options.utm?.utmTerm?.slice(0, 80) ?? null,
      },
      deviceType: viewportBucketForWidth(vw),
      viewportW: vw,
      viewportH: vh,
      startedAtMs: Date.now(),
      maxScrollPct: 0,
      clicks: 0,
      rageClicks: 0,
      deadClicks: 0,
      ctaClicked: false,
      ctaLabel: null,
      furthestStage: initialStage,
      lastPath: entryPath,
    };
    this.pendingEvents = [];
    this.recentTaps = [];
    this.emittedCount = 0;

    this.pushEvent({ kind: "screen_view", targetKey: entryPath });

    if (this.config.flushIntervalMs > 0 && !this.flushTimer) {
      this.flushTimer = setInterval(() => {
        void this.flush();
      }, this.config.flushIntervalMs);
      (this.flushTimer as { unref?: () => void }).unref?.();
    }

    return this.session.sessionId;
  }

  private pushEvent(item: HeatmapEventItemInput): void {
    if (!this.session || !this.isConsented()) return;
    if (this.emittedCount >= SESSION_REPLAY_LIMITS.maxHeatmapEventsPerVisit) {
      return;
    }
    this.emittedCount += 1;
    this.pendingEvents.push(item);
    if (this.pendingEvents.length >= 25) {
      void this.flush();
    }
  }

  trackScreen(
    screenName: string,
    opts?: { stage?: string; viewportW?: number; viewportH?: number }
  ): void {
    if (!this.isConsented()) return;
    if (!this.session) {
      this.startSession({
        screen: screenName,
        viewportW: opts?.viewportW ?? 390,
        viewportH: opts?.viewportH ?? 844,
        initialStage: opts?.stage,
      });
      return;
    }
    const normalized = normalizeScreenPath(screenName);
    this.session.lastPath = normalized;
    if (opts?.stage) {
      this.session.furthestStage = maxFunnelStage(
        this.session.furthestStage,
        opts.stage,
        this.config.funnelStages
      );
    }
    this.pushEvent({ kind: "screen_view", targetKey: normalized });
    if (opts?.stage && this.config.flushImmediateStages.has(opts.stage)) {
      void this.flush();
    }
  }

  trackTap(opts: NativeTapOptions): void {
    if (!this.session || !this.isConsented()) return;
    const width = Math.max(1, opts.screenWidth);
    const height = Math.max(1, opts.screenHeight);
    const x = Math.max(0, opts.x);
    const y = Math.max(0, opts.y);

    // Drop synthetic (0, 0) taps
    if (x === 0 && y === 0) return;

    const now = Date.now();
    this.recentTaps.push({ x, y, ts: now });
    while (
      this.recentTaps.length > 0 &&
      now - this.recentTaps[0].ts > SESSION_REPLAY_LIMITS.rageClickWindowMs
    ) {
      this.recentTaps.shift();
    }
    const nearby = this.recentTaps.filter(
      (t) =>
        Math.hypot(t.x - x, t.y - y) <= SESSION_REPLAY_LIMITS.rageClickRadiusPx
    );

    this.session.clicks += 1;
    let kind: "tap" | "rage_tap" | "dead_click" = "tap";
    if (nearby.length >= SESSION_REPLAY_LIMITS.rageClickCount) {
      kind = "rage_tap";
      this.session.rageClicks += 1;
      this.recentTaps.length = 0;
    } else if (opts.interactive === false) {
      kind = "dead_click";
      this.session.deadClicks += 1;
    }

    if (opts.ctaLabel) {
      this.session.ctaClicked = true;
      if (!this.session.ctaLabel) {
        this.session.ctaLabel = redactPiiText(opts.ctaLabel).slice(0, 100);
      }
    }

    const pageXRatio = Math.max(0, Math.min(1, x / width));
    const relY = Math.max(0, Math.min(1, y / height));
    this.pushEvent({
      kind,
      targetKey: opts.targetKey
        ? redactPiiText(opts.targetKey).slice(0, 200)
        : this.session.lastPath,
      sectionKey: opts.sectionKey
        ? redactPiiText(opts.sectionKey).slice(0, 80)
        : null,
      relX: pageXRatio,
      relY,
      pageXRatio,
      pageY: Math.round(y),
    });
  }

  trackScroll(scrollPct: number, sectionKey?: string | null): void {
    if (!this.session || !this.isConsented()) return;
    const clamped = Math.max(0, Math.min(100, Math.round(scrollPct)));
    if (clamped > this.session.maxScrollPct) {
      this.session.maxScrollPct = clamped;
    }
    if (sectionKey) {
      this.pushEvent({
        kind: "section_view",
        sectionKey: redactPiiText(sectionKey).slice(0, 80),
        scrollPct: clamped,
      });
    }
  }

  trackMilestone(name: string, stage: string): void {
    if (!this.session || !this.isConsented()) return;
    this.session.furthestStage = maxFunnelStage(
      this.session.furthestStage,
      stage,
      this.config.funnelStages
    );
    this.pushEvent({
      kind: "milestone",
      targetKey: redactPiiText(name).slice(0, 120),
    });
    if (this.config.flushImmediateStages.has(stage)) {
      void this.flush();
    }
  }

  handleAppStateChange(
    nextState: "active" | "background" | "inactive" | string
  ): void {
    if (nextState === "background" || nextState === "inactive") {
      void this.flush();
    } else if (nextState === "active") {
      void this.flush();
    }
  }

  private buildBatch(): HeatmapBatchInput | null {
    const s = this.session;
    if (!s) return null;
    const events = this.pendingEvents;
    this.pendingEvents = [];
    const durationMs = Math.min(
      SESSION_REPLAY_LIMITS.maxSessionDurationMs,
      Math.max(0, Date.now() - s.startedAtMs)
    );
    return {
      sessionId: s.sessionId,
      path: s.entryPath,
      platform: this.config.platform,
      locale: s.locale,
      buildId: this.config.buildId,
      variant: s.variant,
      utmSource: s.utm.utmSource,
      utmMedium: s.utm.utmMedium,
      utmCampaign: s.utm.utmCampaign,
      utmContent: s.utm.utmContent,
      utmTerm: s.utm.utmTerm,
      deviceType: s.deviceType,
      viewportW: s.viewportW,
      viewportH: s.viewportH,
      durationMs,
      maxScrollPct: s.maxScrollPct,
      clickCount: s.clicks,
      rageClickCount: s.rageClicks,
      deadClickCount: s.deadClicks,
      ctaClicked: s.ctaClicked,
      ctaLabel: s.ctaLabel,
      furthestStage: s.furthestStage,
      lastPath: s.lastPath,
      events,
    };
  }

  async flush(): Promise<{ sent: number; queued: number }> {
    await this.hydrateQueue();

    if (!this.isConsented()) {
      this.pendingEvents = [];
      this.offlineQueue = [];
      await this.persistQueue();
      return { sent: 0, queued: 0 };
    }

    const fresh = this.buildBatch();
    if (fresh && (fresh.events.length > 0 || fresh.durationMs > 0)) {
      this.offlineQueue.push(fresh);
      if (this.offlineQueue.length > this.config.maxOfflineQueue) {
        this.offlineQueue = this.offlineQueue.slice(-this.config.maxOfflineQueue);
      }
    }

    if (this.flushing || this.offlineQueue.length === 0) {
      return { sent: 0, queued: this.offlineQueue.length };
    }

    this.flushing = true;
    let sent = 0;
    const url = `${this.config.apiBaseUrl}/heatmap`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-replay-platform": this.config.platform,
    };
    if (this.config.clientKey) {
      headers["x-replay-client-key"] = this.config.clientKey;
    }

    try {
      while (this.offlineQueue.length > 0) {
        const next = this.offlineQueue[0];
        try {
          const res = await this.config.fetchImpl(url, {
            method: "POST",
            headers,
            body: JSON.stringify(next),
          });
          if (res.ok || res.status === 204 || res.status === 400) {
            this.offlineQueue.shift();
            if (res.ok) sent += 1;
          } else {
            break;
          }
        } catch {
          break;
        }
      }
      await this.persistQueue();
    } finally {
      this.flushing = false;
    }

    return { sent, queued: this.offlineQueue.length };
  }

  reset(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    this.session = null;
    this.pendingEvents = [];
    this.recentTaps = [];
    this.emittedCount = 0;
  }
}

export function createNativeReplayClient(
  config: NativeReplayConfig
): NativeReplayClient {
  return new NativeReplayClient(config);
}
