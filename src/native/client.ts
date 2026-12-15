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
  /** Native OS platform. */
  platform: Exclude<ReplayPlatform, "web">;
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
  /** Maximum bytes persisted in AsyncStorage for offline queue (default 512KB). */
  maxStorageBytes?: number;
  /** Maximum transient retry attempts per queued batch before dropping (default 5). */
  maxRetriesPerBatch?: number;
  /** Per-request network timeout in ms (default 15000). */
  requestTimeoutMs?: number;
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

interface QueuedBatchEntry {
  batch: HeatmapBatchInput;
  attempts: number;
}

const DEFAULT_MAX_STORAGE_BYTES = 512 * 1024;
const DEFAULT_MAX_RETRIES_PER_BATCH = 5;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const BASE_RETRY_BACKOFF_MS = 1_000;
const MAX_RETRY_BACKOFF_MS = 60_000;

function normalizeScreenPath(screen: string): string {
  const safe = typeof screen === "string" ? screen.trim() : "";
  const clean = redactPiiText(safe).replace(/\s+/g, "_");
  if (!clean) return "screen:Home";
  if (clean.startsWith("/") || clean.startsWith("screen:")) {
    return clean.slice(0, 140);
  }
  return `screen:${clean}`.slice(0, 140);
}

function sanitizeOptionalTag(raw: string | null | undefined, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return redactPiiText(trimmed).slice(0, maxLen);
}

function sanitizeLocale(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length < 2) return null;
  return trimmed.slice(0, 16);
}

function clampFiniteInt(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function generateNativeSessionId(): string {
  const g = globalThis as {
    crypto?: {
      randomUUID?: () => string;
      getRandomValues?: (arr: Uint8Array) => Uint8Array;
    };
  };
  try {
    if (g.crypto && typeof g.crypto.randomUUID === "function") {
      return g.crypto.randomUUID().replace(/-/g, "");
    }
    if (g.crypto && typeof g.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      g.crypto.getRandomValues(bytes);
      let hex = "";
      for (let i = 0; i < bytes.length; i++) {
        hex += bytes[i].toString(16).padStart(2, "0");
      }
      return hex;
    }
  } catch {
    // Fall through
  }
  return `rn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function isPermanentDropStatus(status: number): boolean {
  return (
    status === 204 ||
    status === 400 ||
    status === 404 ||
    status === 413 ||
    status === 422
  );
}

/**
 * Pure TypeScript React Native replay/heatmap/funnel client.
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
      | "maxStorageBytes"
      | "maxRetriesPerBatch"
      | "requestTimeoutMs"
      | "flushIntervalMs"
    >
  > & {
    funnelStages: readonly string[];
    flushImmediateStages: ReadonlySet<string>;
    clientKey?: string;
    consentCheck?: () => boolean;
    storage?: AsyncKeyValueStorage;
    fetchImpl?: typeof fetch;
  };

  private session: InternalNativeSession | null = null;
  private pendingEvents: HeatmapEventItemInput[] = [];
  private offlineQueue: QueuedBatchEntry[] = [];
  private recentTaps: Array<{ x: number; y: number; ts: number }> = [];
  private emittedCount = 0;
  private flushFinished: Promise<void> | null = null;
  private generation = 0;
  private revoked = false;
  private activeRequest: AbortController | null = null;
  private storageWrites = Promise.resolve();
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private hydratePromise: Promise<void> | null = null;
  private nextRetryAtMs = 0;
  private consecutiveFailures = 0;
  private backgrounded = false;
  private dirty = false;

  constructor(config: NativeReplayConfig) {
    this.config = {
      apiBaseUrl: config.apiBaseUrl.replace(/\/+$/, ""),
      platform: config.platform,
      buildId: (config.buildId ?? `${config.platform}-app`).trim().slice(0, 64) || `${config.platform}-app`,
      funnelStages:
        config.funnelStages && config.funnelStages.length > 0
          ? [...config.funnelStages]
          : DEFAULT_FUNNEL_STAGES,
      flushImmediateStages: new Set(
        config.flushImmediateStages ?? ["checkout", "paid"]
      ),
      clientKey: config.clientKey,
      consentCheck: config.consentCheck,
      storage: config.storage,
      queueStorageKey: config.queueStorageKey ?? "rk_native_queue_v1",
      maxOfflineQueue: clampFiniteInt(config.maxOfflineQueue ?? 25, 1, 200, 25),
      maxStorageBytes: clampFiniteInt(
        config.maxStorageBytes ?? DEFAULT_MAX_STORAGE_BYTES,
        8 * 1024,
        4 * 1024 * 1024,
        DEFAULT_MAX_STORAGE_BYTES
      ),
      maxRetriesPerBatch: clampFiniteInt(
        config.maxRetriesPerBatch ?? DEFAULT_MAX_RETRIES_PER_BATCH,
        1,
        20,
        DEFAULT_MAX_RETRIES_PER_BATCH
      ),
      requestTimeoutMs: clampFiniteInt(
        config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        50,
        60_000,
        DEFAULT_REQUEST_TIMEOUT_MS
      ),
      flushIntervalMs:
        config.flushIntervalMs !== undefined
          ? Math.max(0, Math.round(config.flushIntervalMs))
          : SESSION_REPLAY_LIMITS.heatmapFlushIntervalMs,
      fetchImpl: config.fetchImpl ?? globalThis.fetch,
    };
  }

  private isConsented(): boolean {
    if (this.revoked) return false;
    if (!this.config.consentCheck) return true;
    try {
      return Boolean(this.config.consentCheck());
    } catch {
      return false;
    }
  }

  private safeFlush(force = false): void {
    void this.flush({ force }).catch(() => {
      // Never emit unhandled promise rejections into host RN apps
    });
  }

  private startFlushTimer(): void {
    if (this.config.flushIntervalMs <= 0 || this.flushTimer || this.backgrounded) {
      return;
    }
    this.flushTimer = setInterval(() => {
      this.safeFlush(false);
    }, this.config.flushIntervalMs);
    (this.flushTimer as { unref?: () => void }).unref?.();
  }

  private stopFlushTimer(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private hydrateQueue(): Promise<void> {
    if (this.hydratePromise) return this.hydratePromise;
    if (!this.config.storage) {
      this.hydratePromise = Promise.resolve();
      return this.hydratePromise;
    }
    const generation = this.generation;
    this.hydratePromise = (async () => {
      try {
        const raw = await this.config.storage!.getItem(this.config.queueStorageKey);
        if (generation !== this.generation || !raw) return;
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        const restored: QueuedBatchEntry[] = [];
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          if (rec.batch && typeof rec.batch === "object") {
            restored.push({
              batch: rec.batch as HeatmapBatchInput,
              attempts:
                typeof rec.attempts === "number" && Number.isFinite(rec.attempts)
                  ? Math.max(0, Math.floor(rec.attempts))
                  : 0,
            });
          } else if (typeof rec.sessionId === "string" && typeof rec.path === "string") {
            restored.push({
              batch: item as HeatmapBatchInput,
              attempts: 0,
            });
          }
        }
        if (restored.length > 0) {
          this.offlineQueue = [
            ...restored.slice(-this.config.maxOfflineQueue),
            ...this.offlineQueue,
          ].slice(-this.config.maxOfflineQueue);
        }
      } catch {
        // Ignore corrupt storage
      }
    })();
    return this.hydratePromise;
  }

  // Serialize removals behind pending writes so opting out cannot leave a stale batch on disk.
  private persistQueue(): Promise<void> {
    this.storageWrites = this.storageWrites.then(() => this.writeQueue());
    return this.storageWrites;
  }

  private async writeQueue(): Promise<void> {
    if (!this.config.storage) return;
    try {
      if (this.offlineQueue.length === 0) {
        await this.config.storage.removeItem(this.config.queueStorageKey);
        return;
      }
      if (this.offlineQueue.length > this.config.maxOfflineQueue) {
        this.offlineQueue = this.offlineQueue.slice(-this.config.maxOfflineQueue);
      }
      let serialized = JSON.stringify(this.offlineQueue);
      while (
        serialized.length > this.config.maxStorageBytes &&
        this.offlineQueue.length > 1
      ) {
        this.offlineQueue.shift();
        serialized = JSON.stringify(this.offlineQueue);
      }
      if (serialized.length <= this.config.maxStorageBytes) {
        await this.config.storage.setItem(this.config.queueStorageKey, serialized);
      }
    } catch {
      // Ignore storage quota errors
    }
  }

  private enqueuePendingBatches(): void {
    const batches = this.buildBatches();
    for (const batch of batches) {
      this.offlineQueue.push({ batch, attempts: 0 });
    }
    if (this.offlineQueue.length > this.config.maxOfflineQueue) {
      this.offlineQueue = this.offlineQueue.slice(-this.config.maxOfflineQueue);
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

    // Preserve any unsent events from the previous session in the offline queue.
    if (this.session && this.pendingEvents.length > 0) {
      this.enqueuePendingBatches();
    }

    const vw = clampFiniteInt(options.viewportW, 200, 10_000, 390);
    const vh = clampFiniteInt(options.viewportH, 200, 10_000, 844);
    const entryPath = normalizeScreenPath(options.screen);
    const initialStage =
      options.initialStage &&
      this.config.funnelStages.includes(options.initialStage)
        ? options.initialStage
        : this.config.funnelStages[0];

    this.session = {
      sessionId: generateNativeSessionId(),
      entryPath,
      locale: sanitizeLocale(options.locale),
      variant: sanitizeOptionalTag(options.variant, 64),
      utm: {
        utmSource: sanitizeOptionalTag(options.utm?.utmSource, 80),
        utmMedium: sanitizeOptionalTag(options.utm?.utmMedium, 80),
        utmCampaign: sanitizeOptionalTag(options.utm?.utmCampaign, 80),
        utmContent: sanitizeOptionalTag(options.utm?.utmContent, 80),
        utmTerm: sanitizeOptionalTag(options.utm?.utmTerm, 80),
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
    this.dirty = true;

    this.pushEvent({ kind: "screen_view", targetKey: entryPath });
    this.startFlushTimer();

    return this.session.sessionId;
  }

  private pushEvent(item: HeatmapEventItemInput): void {
    if (!this.session || !this.isConsented()) return;
    if (this.emittedCount >= SESSION_REPLAY_LIMITS.maxHeatmapEventsPerVisit) {
      return;
    }
    this.emittedCount += 1;
    this.dirty = true;
    const startedAtMs = this.session?.startedAtMs;
    const tMs =
      typeof startedAtMs === "number"
        ? Math.min(
            SESSION_REPLAY_LIMITS.maxSessionDurationMs,
            Math.max(0, Date.now() - startedAtMs)
          )
        : undefined;
    this.pendingEvents.push(tMs === undefined ? item : { ...item, tMs });
    if (this.pendingEvents.length >= 25) {
      this.safeFlush(false);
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
      this.safeFlush(true);
    }
  }

  trackTap(opts: NativeTapOptions): void {
    if (!this.session || !this.isConsented()) return;
    if (
      !Number.isFinite(opts.x) ||
      !Number.isFinite(opts.y) ||
      !Number.isFinite(opts.screenWidth) ||
      !Number.isFinite(opts.screenHeight)
    ) {
      return;
    }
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
    if (this.recentTaps.length > 20) {
      this.recentTaps.splice(0, this.recentTaps.length - 20);
    }
    let nearbyCount = 0;
    for (let i = 0; i < this.recentTaps.length; i++) {
      const t = this.recentTaps[i];
      if (Math.hypot(t.x - x, t.y - y) <= SESSION_REPLAY_LIMITS.rageClickRadiusPx) {
        nearbyCount += 1;
      }
    }

    this.session.clicks += 1;
    let kind: "tap" | "rage_tap" | "dead_click" = "tap";
    if (nearbyCount >= SESSION_REPLAY_LIMITS.rageClickCount) {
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
      pageY: clampFiniteInt(y, 0, 100_000, 0),
    });
  }

  trackScroll(scrollPct: number, sectionKey?: string | null): void {
    if (!this.session || !this.isConsented()) return;
    if (!Number.isFinite(scrollPct)) return;
    const clamped = Math.max(0, Math.min(100, Math.round(scrollPct)));
    if (clamped > this.session.maxScrollPct) {
      this.session.maxScrollPct = clamped;
      this.dirty = true;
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
      this.safeFlush(true);
    }
  }

  handleAppStateChange(
    nextState: "active" | "background" | "inactive" | string
  ): void {
    if (nextState === "background" || nextState === "inactive") {
      this.backgrounded = true;
      this.stopFlushTimer();
      this.safeFlush(true);
    } else if (nextState === "active") {
      this.backgrounded = false;
      if (this.session) {
        this.startFlushTimer();
      }
      this.safeFlush(true);
    }
  }

  private buildBatches(): HeatmapBatchInput[] {
    const s = this.session;
    if (!s) return [];
    const events = this.pendingEvents;
    const wasDirty = this.dirty;
    this.pendingEvents = [];
    this.dirty = false;
    const durationMs = Math.min(
      SESSION_REPLAY_LIMITS.maxSessionDurationMs,
      Math.max(0, Date.now() - s.startedAtMs)
    );
    const makeBatch = (slice: HeatmapEventItemInput[]): HeatmapBatchInput => ({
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
      events: slice,
    });

    if (events.length === 0) {
      return wasDirty ? [makeBatch([])] : [];
    }

    const maxPerBatch = SESSION_REPLAY_LIMITS.maxHeatmapEventsPerBatch;
    const batches: HeatmapBatchInput[] = [];
    for (let i = 0; i < events.length; i += maxPerBatch) {
      batches.push(makeBatch(events.slice(i, i + maxPerBatch)));
    }
    return batches;
  }

  private async postWithTimeout(
    url: string,
    headers: Record<string, string>,
    body: string
  ): Promise<Response> {
    const fetchFn = this.config.fetchImpl;
    if (typeof fetchFn !== "function") {
      throw new Error("fetch_unavailable");
    }
    if (typeof AbortController === "undefined") {
      return fetchFn(url, { method: "POST", headers, body });
    }
    const controller = new AbortController();
    this.activeRequest = controller;
    const timer = setTimeout(() => {
      controller.abort();
    }, this.config.requestTimeoutMs);
    try {
      return await fetchFn(url, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (this.activeRequest === controller) this.activeRequest = null;
    }
  }

  async flush(options?: { force?: boolean }): Promise<{ sent: number; queued: number }> {
    const generation = this.generation;
    if (this.revoked) return { sent: 0, queued: 0 };
    if (this.isConsented()) await this.hydrateQueue();
    if (generation !== this.generation) return { sent: 0, queued: 0 };
    if (!this.isConsented()) {
      await this.discardQueue();
      return { sent: 0, queued: 0 };
    }

    this.enqueuePendingBatches();

    if (this.flushFinished || this.offlineQueue.length === 0) {
      // Wait for delivery and persistence before reporting the remaining queue.
      if (this.flushFinished) await this.flushFinished;
      return { sent: 0, queued: this.offlineQueue.length };
    }

    // Respect exponential backoff on automatic flushes; explicit flush() or force bypasses cooldown.
    const bypassCooldown = options?.force !== false;
    if (!bypassCooldown && Date.now() < this.nextRetryAtMs) {
      await this.persistQueue();
      return { sent: 0, queued: this.offlineQueue.length };
    }

    let finish!: () => void;
    this.flushFinished = new Promise<void>((resolve) => { finish = resolve; });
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
        if (generation !== this.generation) break;
        if (!this.isConsented()) {
          await this.discardQueue();
          break;
        }
        const entry = this.offlineQueue[0];
        let body: string;
        try {
          body = JSON.stringify(entry.batch);
        } catch {
          this.offlineQueue.shift();
          continue;
        }
        try {
          const res = await this.postWithTimeout(url, headers, body);
          if (generation !== this.generation) break;
          if (res.ok && res.status !== 204) {
            this.offlineQueue.shift();
            sent += 1;
            this.consecutiveFailures = 0;
            this.nextRetryAtMs = 0;
          } else if (isPermanentDropStatus(res.status)) {
            this.offlineQueue.shift();
            this.consecutiveFailures = 0;
            this.nextRetryAtMs = 0;
          } else {
            entry.attempts += 1;
            if (entry.attempts >= this.config.maxRetriesPerBatch) {
              this.offlineQueue.shift();
            }
            this.consecutiveFailures += 1;
            const backoff = Math.min(
              MAX_RETRY_BACKOFF_MS,
              BASE_RETRY_BACKOFF_MS *
                Math.pow(2, Math.min(this.consecutiveFailures - 1, 6))
            );
            this.nextRetryAtMs = Date.now() + backoff;
            break;
          }
        } catch {
          if (generation !== this.generation) break;
          entry.attempts += 1;
          if (entry.attempts >= this.config.maxRetriesPerBatch) {
            this.offlineQueue.shift();
          }
          this.consecutiveFailures += 1;
          const backoff = Math.min(
            MAX_RETRY_BACKOFF_MS,
            BASE_RETRY_BACKOFF_MS *
              Math.pow(2, Math.min(this.consecutiveFailures - 1, 6))
          );
          this.nextRetryAtMs = Date.now() + backoff;
          break;
        }
      }
      if (generation === this.generation) {
        if (this.isConsented()) await this.persistQueue();
        else await this.discardQueue();
      }
    } finally {
      this.flushFinished = null;
      finish();
    }

    return { sent, queued: this.offlineQueue.length };
  }

  reset(): void {
    this.stopFlushTimer();
    this.session = null;
    this.pendingEvents = [];
    this.recentTaps = [];
    this.emittedCount = 0;
    this.dirty = false;
    this.consecutiveFailures = 0;
    this.nextRetryAtMs = 0;
  }

  private discardQueue(): Promise<void> {
    this.dispose();
    // A delayed storage read must never resurrect the previous session.
    this.hydratePromise = Promise.resolve();
    return this.persistQueue();
  }

  /** Discard pending data, cancel delivery and retire this client. Create a new one after opt-in. */
  revokeConsent(): Promise<void> {
    if (this.revoked) return this.storageWrites;
    this.revoked = true;
    return this.discardQueue();
  }

  dispose(): void {
    this.generation++;
    this.activeRequest?.abort();
    this.reset();
    this.offlineQueue = [];
  }
}

export function createNativeReplayClient(
  config: NativeReplayConfig
): NativeReplayClient {
  return new NativeReplayClient(config);
}
