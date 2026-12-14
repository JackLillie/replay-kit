import { gunzipSync, strFromU8 } from "fflate";
import {
  DEFAULT_FUNNEL_STAGES,
  chunkMetaSchema,
  heatmapBatchSchema,
  maxFunnelStage,
  redactPiiText,
  validateRrwebEventArray,
  type HeatmapClickCluster,
  type HeatmapPoint,
  type HeatmapSectionStat,
  type HeatmapSummaryResult,
  type ReplayDetailResult,
  type ReplaySessionRow,
  type SessionReplayMarker,
  type ViewportBucket,
} from "../../dist/core.mjs";

export const DEMO_FUNNEL_STAGES = [
  "entry",
  "engage",
  "paywall",
  "checkout",
  "paid",
] as const;

export const DEMO_TRACKED_PATHS = ["/plans.html"] as const;

export interface StoredReplayChunk {
  seq: number;
  byteSize: number;
  events: unknown[];
}

export interface StoredDemoSession {
  session: ReplaySessionRow;
  markers: SessionReplayMarker[];
  chunks: StoredReplayChunk[];
}

export interface SeedSessionBundle {
  ageMinutes: number;
  session: ReplaySessionRow;
  markers: SessionReplayMarker[];
  events: unknown[];
}

export interface DemoStoreStats {
  sessions: number;
  liveSessions: number;
  events: number;
  chunks: number;
  totalBytes: number;
  latestLiveSessionId: string | null;
}

type Listener = (stats: DemoStoreStats) => void;

const DAY_MS = 24 * 60 * 60 * 1000;
const POINTER_KINDS = new Set([
  "click",
  "rage_click",
  "dead_click",
  "tap",
  "rage_tap",
]);

function roundPct(n: number, d: number): number {
  if (d <= 0) return 0;
  return Math.round((n / d) * 1000) / 10;
}

function decodeBase64UrlJson(encoded: string): unknown {
  const padded = encoded
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(Math.ceil(encoded.length / 4) * 4, "=");
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export class DemoReplayStore {
  private readonly records = new Map<string, StoredDemoSession>();
  private readonly seedIds = new Set<string>();
  private readonly listeners = new Set<Listener>();
  private latestLiveSessionId: string | null = null;
  private seedData: SeedSessionBundle[] = [];

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    const snap = this.getStats();
    for (const fn of [...this.listeners]) {
      try {
        fn(snap);
      } catch {
        // Ignore listener errors
      }
    }
  }

  loadSeedBundles(bundles: SeedSessionBundle[]): void {
    this.seedData = bundles;
    const now = Date.now();
    for (const item of bundles) {
      if (this.records.has(item.session.sessionId)) continue;
      const origStart = new Date(item.session.startedAt).getTime();
      const targetStart = now - item.ageMinutes * 60_000;
      const deltaMs = Number.isFinite(origStart) ? targetStart - origStart : 0;

      const shiftedSession: ReplaySessionRow = {
        ...item.session,
        startedAt: new Date(
          (Number.isFinite(origStart) ? origStart : targetStart) + deltaMs
        ).toISOString(),
        lastSeenAt: new Date(
          new Date(item.session.lastSeenAt).getTime() + deltaMs
        ).toISOString(),
      };

      const shiftedMarkers: SessionReplayMarker[] = item.markers.map((m) => ({
        ...m,
        createdAt: new Date(
          new Date(m.createdAt).getTime() + deltaMs
        ).toISOString(),
      }));

      this.seedIds.add(shiftedSession.sessionId);
      this.records.set(shiftedSession.sessionId, {
        session: shiftedSession,
        markers: shiftedMarkers,
        chunks:
          item.events.length > 0
            ? [
                {
                  seq: 0,
                  byteSize: shiftedSession.totalBytes || 0,
                  events: item.events,
                },
              ]
            : [],
      });
    }
    this.emit();
  }

  reset(): void {
    this.records.clear();
    this.seedIds.clear();
    this.latestLiveSessionId = null;
    if (this.seedData.length > 0) {
      this.loadSeedBundles(this.seedData);
    } else {
      this.emit();
    }
  }

  getStats(): DemoStoreStats {
    let events = 0;
    let chunks = 0;
    let totalBytes = 0;
    let liveSessions = 0;
    for (const [id, rec] of this.records.entries()) {
      events += rec.markers.length;
      chunks += rec.session.chunkCount;
      totalBytes += rec.session.totalBytes;
      if (!this.seedIds.has(id)) liveSessions += 1;
    }
    return {
      sessions: this.records.size,
      liveSessions,
      events,
      chunks,
      totalBytes,
      latestLiveSessionId: this.latestLiveSessionId,
    };
  }

  exportAll(): SeedSessionBundle[] {
    const out: SeedSessionBundle[] = [];
    for (const rec of this.records.values()) {
      const events = rec.chunks
        .slice()
        .sort((a, b) => a.seq - b.seq)
        .flatMap((c) => c.events);
      out.push({
        ageMinutes: 15,
        session: rec.session,
        markers: rec.markers,
        events,
      });
    }
    return out;
  }

  private upsertSessionFromMeta(meta: {
    sessionId: string;
    path: string;
    platform: "web" | "ios" | "android";
    locale?: string | null;
    buildId: string;
    variant?: string | null;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    deviceType: ViewportBucket;
    viewportW: number;
    viewportH: number;
    durationMs: number;
    maxScrollPct: number;
    clickCount: number;
    rageClickCount: number;
    deadClickCount: number;
    ctaClicked: boolean;
    ctaLabel?: string | null;
    furthestStage: string;
    lastPath?: string | null;
  }): StoredDemoSession {
    const nowIso = new Date().toISOString();
    const existing = this.records.get(meta.sessionId);
    if (existing) {
      const s = existing.session;
      s.durationMs = Math.max(s.durationMs, meta.durationMs);
      s.maxScrollPct = Math.max(s.maxScrollPct, meta.maxScrollPct);
      s.clickCount = Math.max(s.clickCount, meta.clickCount);
      s.rageClickCount = Math.max(s.rageClickCount, meta.rageClickCount);
      s.deadClickCount = Math.max(s.deadClickCount, meta.deadClickCount);
      s.ctaClicked = s.ctaClicked || meta.ctaClicked;
      s.ctaLabel = s.ctaLabel ?? (meta.ctaLabel ? redactPiiText(meta.ctaLabel) : null);
      s.furthestStage = maxFunnelStage(
        s.furthestStage,
        meta.furthestStage,
        DEMO_FUNNEL_STAGES
      );
      s.lastPath = meta.lastPath ?? s.lastPath;
      s.lastSeenAt = nowIso;
      return existing;
    }

    const startedMs = Math.max(0, Date.now() - Math.max(0, meta.durationMs));
    const startedIso = new Date(startedMs).toISOString();
    const created: StoredDemoSession = {
      session: {
        id: makeId("sess"),
        sessionId: meta.sessionId,
        path: meta.path,
        platform: meta.platform,
        locale: meta.locale ?? "en",
        buildId: meta.buildId,
        variant: meta.variant ?? null,
        utmSource: meta.utmSource ?? null,
        utmMedium: meta.utmMedium ?? null,
        utmCampaign: meta.utmCampaign ?? null,
        utmContent: meta.utmContent ?? null,
        utmTerm: meta.utmTerm ?? null,
        deviceType: meta.deviceType,
        inAppBrowser: null,
        viewportW: meta.viewportW,
        viewportH: meta.viewportH,
        country: "GB",
        durationMs: meta.durationMs,
        maxScrollPct: meta.maxScrollPct,
        clickCount: meta.clickCount,
        rageClickCount: meta.rageClickCount,
        deadClickCount: meta.deadClickCount,
        ctaClicked: meta.ctaClicked,
        ctaLabel: meta.ctaLabel ? redactPiiText(meta.ctaLabel) : null,
        furthestStage: DEMO_FUNNEL_STAGES.includes(
          meta.furthestStage as (typeof DEMO_FUNNEL_STAGES)[number]
        )
          ? meta.furthestStage
          : DEMO_FUNNEL_STAGES[0],
        lastPath: meta.lastPath ?? meta.path,
        hasReplay: false,
        chunkCount: 0,
        totalBytes: 0,
        storageBackend: "memory",
        r2DatePrefix: nowIso.slice(0, 10),
        startedAt: startedIso,
        lastSeenAt: nowIso,
      },
      markers: [],
      chunks: [],
    };

    this.records.set(meta.sessionId, created);
    if (!this.seedIds.has(meta.sessionId)) {
      this.latestLiveSessionId = meta.sessionId;
    }
    return created;
  }

  ingestHeatmap(rawBody: string): { ok: true; acceptedEvents: number } | { error: string; status: number } {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return { error: "invalid_json", status: 400 };
    }
    const parsed = heatmapBatchSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return { error: "invalid_payload", status: 400 };
    }
    const batch = parsed.data;
    const rec = this.upsertSessionFromMeta(batch);
    const nowMs = Date.now();
    for (const ev of batch.events) {
      rec.markers.push({
        id: makeId("mk"),
        kind: ev.kind,
        targetKey: ev.targetKey ? redactPiiText(ev.targetKey).slice(0, 240) : null,
        sectionKey: ev.sectionKey ? redactPiiText(ev.sectionKey).slice(0, 80) : null,
        relX: ev.relX ?? null,
        relY: ev.relY ?? null,
        pageXRatio: ev.pageXRatio ?? null,
        pageY: ev.pageY ?? null,
        scrollPct: ev.scrollPct ?? null,
        dwellMs: ev.dwellMs ?? null,
        // Same rule as the real server: date each event by its own time in the session.
        createdAt: new Date(
          typeof ev.tMs === "number"
            ? nowMs - Math.max(0, batch.durationMs - Math.min(ev.tMs, batch.durationMs))
            : nowMs
        ).toISOString(),
      });
    }
    this.emit();
    return { ok: true, acceptedEvents: batch.events.length };
  }

  ingestChunk(
    encodedMeta: string,
    compressedBytes: Uint8Array
  ): { ok: true; chunkCount: number; totalBytes: number } | { error: string; status: number } {
    let metaObj: unknown;
    try {
      metaObj = decodeBase64UrlJson(encodedMeta);
    } catch {
      return { error: "invalid_chunk_meta", status: 400 };
    }
    const metaParsed = chunkMetaSchema.safeParse(metaObj);
    if (!metaParsed.success) {
      return { error: "invalid_chunk_meta", status: 400 };
    }

    let events: unknown[];
    try {
      const decompressed = gunzipSync(compressedBytes);
      const parsed = JSON.parse(strFromU8(decompressed));
      const check = validateRrwebEventArray(parsed);
      if (!check.ok) {
        return { error: check.reason, status: 400 };
      }
      events = parsed as unknown[];
    } catch {
      return { error: "gunzip_failed", status: 400 };
    }

    const meta = metaParsed.data;
    const rec = this.upsertSessionFromMeta(meta);
    const existingIdx = rec.chunks.findIndex((c) => c.seq === meta.seq);
    const chunkEntry: StoredReplayChunk = {
      seq: meta.seq,
      byteSize: compressedBytes.byteLength,
      events,
    };
    if (existingIdx >= 0) {
      rec.chunks[existingIdx] = chunkEntry;
    } else {
      rec.chunks.push(chunkEntry);
    }

    rec.session.hasReplay = true;
    rec.session.chunkCount = Math.max(rec.session.chunkCount, meta.seq + 1);
    rec.session.totalBytes = rec.chunks.reduce((sum, c) => sum + c.byteSize, 0);
    rec.session.lastSeenAt = new Date().toISOString();

    this.emit();
    return {
      ok: true,
      chunkCount: rec.session.chunkCount,
      totalBytes: rec.session.totalBytes,
    };
  }

  listReplays(params: URLSearchParams): {
    sessions: ReplaySessionRow[];
    total: number;
    campaigns: string[];
  } {
    const days = Math.max(1, Math.min(30, Number(params.get("days") || 7)));
    const sinceMs = Date.now() - days * DAY_MS;
    const pathFilter = params.get("path") || "";
    const deviceFilter = params.get("deviceType") || "";
    const platformFilter = params.get("platform") || "";
    const stageFilter = params.get("stage") || "all";
    const rageOnly = params.get("rageOnly") === "true";
    const hasReplayOnly = params.get("hasReplayOnly") === "true";
    const sort = params.get("sort") || "newest";
    const limit = Math.max(1, Math.min(100, Number(params.get("limit") || 50)));
    const offset = Math.max(0, Number(params.get("offset") || 0));

    const campaigns = new Set<string>();
    const filtered: ReplaySessionRow[] = [];

    for (const rec of this.records.values()) {
      const s = rec.session;
      if (new Date(s.startedAt).getTime() < sinceMs) continue;
      if (s.utmCampaign) campaigns.add(s.utmCampaign);
      if (pathFilter && s.path !== pathFilter) continue;
      if (deviceFilter && s.deviceType !== deviceFilter) continue;
      if (platformFilter && s.platform !== platformFilter) continue;
      if (rageOnly && s.rageClickCount <= 0) continue;
      if (hasReplayOnly && !s.hasReplay) continue;

      if (stageFilter && stageFilter !== "all") {
        if (stageFilter === "dropped_after_entry") {
          if (s.furthestStage !== DEMO_FUNNEL_STAGES[0]) continue;
        } else if (stageFilter.startsWith("dropped_at_")) {
          if (s.furthestStage !== stageFilter.slice("dropped_at_".length)) continue;
        } else if (s.furthestStage !== stageFilter) {
          continue;
        }
      }
      filtered.push(s);
    }

    filtered.sort((a, b) => {
      if (sort === "longest") return b.durationMs - a.durationMs;
      if (sort === "most_clicks") return b.clickCount - a.clickCount;
      if (sort === "most_rage") {
        return (
          b.rageClickCount - a.rageClickCount ||
          b.deadClickCount - a.deadClickCount
        );
      }
      if (sort === "deepest_scroll") return b.maxScrollPct - a.maxScrollPct;
      return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
    });

    return {
      sessions: filtered.slice(offset, offset + limit),
      total: filtered.length,
      campaigns: [...campaigns].sort(),
    };
  }

  getReplayDetail(sessionId: string): ReplayDetailResult | null {
    const rec = this.records.get(sessionId);
    if (!rec) return null;
    const events = rec.chunks
      .slice()
      .sort((a, b) => a.seq - b.seq)
      .flatMap((c) => c.events)
      .sort((a, b) => {
        const ta = typeof (a as { timestamp?: number })?.timestamp === "number"
          ? (a as { timestamp: number }).timestamp
          : 0;
        const tb = typeof (b as { timestamp?: number })?.timestamp === "number"
          ? (b as { timestamp: number }).timestamp
          : 0;
        return ta - tb;
      });
    return {
      session: { ...rec.session },
      markers: rec.markers.slice(),
      events,
    };
  }

  deleteReplay(sessionId: string): boolean {
    const existed = this.records.delete(sessionId);
    if (existed) {
      if (this.latestLiveSessionId === sessionId) {
        this.latestLiveSessionId = null;
      }
      this.emit();
    }
    return existed;
  }

  getHeatmapSummary(params: URLSearchParams): HeatmapSummaryResult {
    const path = params.get("path") || DEMO_TRACKED_PATHS[0];
    const viewportBucket = (params.get("viewportBucket") || "") as ViewportBucket | "";
    const platform = params.get("platform") || "";
    const days = Math.max(1, Math.min(30, Number(params.get("days") || 7)));
    const sinceMs = Date.now() - days * DAY_MS;

    const matchingSessions: StoredDemoSession[] = [];
    for (const rec of this.records.values()) {
      const s = rec.session;
      if (s.path !== path) continue;
      if (new Date(s.startedAt).getTime() < sinceMs) continue;
      if (viewportBucket && s.deviceType !== viewportBucket) continue;
      if (platform && s.platform !== platform) continue;
      matchingSessions.push(rec);
    }

    const totalSessions = matchingSessions.length;
    const depths = [0, 10, 25, 50, 75, 90, 100];
    const depthReached = new Array<number>(depths.length).fill(0);
    let totalClicks = 0;
    let totalRageClicks = 0;
    let totalDeadClicks = 0;
    let sumFold = 0;

    const clusterMap = new Map<
      string,
      {
        targetKey: string;
        sectionKey: string | null;
        clicks: number;
        rageClicks: number;
        deadClicks: number;
        sumRelX: number;
        sumRelY: number;
        sumPageXRatio: number;
        sumPageY: number;
        coordCount: number;
      }
    >();
    const points: HeatmapPoint[] = [];
    const sectionMap = new Map<
      string,
      { sessions: Set<string>; dwellSum: number; dwellCount: number }
    >();

    for (const rec of matchingSessions) {
      const s = rec.session;
      totalClicks += s.clickCount;
      totalRageClicks += s.rageClickCount;
      totalDeadClicks += s.deadClickCount;
      sumFold += s.viewportH;
      for (let d = 0; d < depths.length; d++) {
        if (s.maxScrollPct >= depths[d]) depthReached[d] += 1;
        else break;
      }

      for (const m of rec.markers) {
        if (POINTER_KINDS.has(m.kind)) {
          const key = m.targetKey || m.sectionKey || "page";
          let cluster = clusterMap.get(key);
          if (!cluster) {
            cluster = {
              targetKey: key,
              sectionKey: m.sectionKey,
              clicks: 0,
              rageClicks: 0,
              deadClicks: 0,
              sumRelX: 0,
              sumRelY: 0,
              sumPageXRatio: 0,
              sumPageY: 0,
              coordCount: 0,
            };
            clusterMap.set(key, cluster);
          }
          cluster.clicks += 1;
          if (m.kind === "rage_click" || m.kind === "rage_tap") {
            cluster.rageClicks += 1;
          }
          if (m.kind === "dead_click") {
            cluster.deadClicks += 1;
          }
          if (m.sectionKey && !cluster.sectionKey) {
            cluster.sectionKey = m.sectionKey;
          }
          cluster.sumRelX += m.relX ?? 0.5;
          cluster.sumRelY += m.relY ?? 0.5;
          cluster.sumPageXRatio += m.pageXRatio ?? 0.5;
          cluster.sumPageY += m.pageY ?? 0;
          cluster.coordCount += 1;

          points.push({
            kind: m.kind,
            targetKey: m.targetKey,
            relX: m.relX,
            relY: m.relY,
            pageXRatio: m.pageXRatio,
            pageY: m.pageY,
          });
        } else if (m.kind === "section_view" && m.sectionKey) {
          let sec = sectionMap.get(m.sectionKey);
          if (!sec) {
            sec = { sessions: new Set(), dwellSum: 0, dwellCount: 0 };
            sectionMap.set(m.sectionKey, sec);
          }
          sec.sessions.add(s.sessionId);
          if (typeof m.dwellMs === "number") {
            sec.dwellSum += m.dwellMs;
            sec.dwellCount += 1;
          }
        }
      }
    }

    const clickClusters: HeatmapClickCluster[] = [...clusterMap.values()]
      .sort((a, b) => b.clicks - a.clicks)
      .slice(0, 60)
      .map((c) => ({
        targetKey: c.targetKey,
        sectionKey: c.sectionKey,
        clicks: c.clicks,
        rageClicks: c.rageClicks,
        deadClicks: c.deadClicks,
        avgRelX: Math.round((c.sumRelX / Math.max(1, c.coordCount)) * 1000) / 1000,
        avgRelY: Math.round((c.sumRelY / Math.max(1, c.coordCount)) * 1000) / 1000,
        avgPageXRatio:
          Math.round((c.sumPageXRatio / Math.max(1, c.coordCount)) * 1000) / 1000,
        avgPageY: Math.round(c.sumPageY / Math.max(1, c.coordCount)),
      }));

    const sections: HeatmapSectionStat[] = [...sectionMap.entries()]
      .map(([sectionKey, v]) => ({
        sectionKey,
        sessionsReached: v.sessions.size,
        reachPct: roundPct(v.sessions.size, totalSessions),
        avgDwellMs: v.dwellCount > 0 ? Math.round(v.dwellSum / v.dwellCount) : 0,
      }))
      .sort((a, b) => b.sessionsReached - a.sessionsReached);

    return {
      path,
      days,
      viewportBucket: viewportBucket || "all",
      platform: (platform || "all") as HeatmapSummaryResult["platform"],
      totalSessions,
      totalClicks,
      totalRageClicks,
      totalDeadClicks,
      avgFoldPx:
        totalSessions > 0
          ? Math.round(sumFold / totalSessions)
          : viewportBucket === "desktop"
            ? 800
            : 844,
      scrollDepthBands: depths.map((depthPct, i) => ({
        depthPct,
        sessionsReached: depthReached[i],
        reachPct: roundPct(depthReached[i], totalSessions),
      })),
      clickClusters,
      points: points.slice(0, 2000),
      sections,
    };
  }
}

declare global {
  interface Window {
    __REPLAY_KIT_DEMO_STORE__?: DemoReplayStore;
    __REPLAY_KIT_DEMO_INSTALLED__?: boolean;
  }
}

export function getSharedDemoStore(): DemoReplayStore {
  try {
    if (
      typeof window !== "undefined" &&
      window.parent &&
      window.parent !== window &&
      window.parent.__REPLAY_KIT_DEMO_STORE__
    ) {
      return window.parent.__REPLAY_KIT_DEMO_STORE__;
    }
  } catch {
    // Fallback to local window store if cross-origin
  }
  if (!window.__REPLAY_KIT_DEMO_STORE__) {
    window.__REPLAY_KIT_DEMO_STORE__ = new DemoReplayStore();
  }
  return window.__REPLAY_KIT_DEMO_STORE__;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

async function readBodyAsText(body: BodyInit | null | undefined): Promise<string> {
  if (!body) return "";
  if (typeof body === "string") return body;
  if (body instanceof Blob) return body.text();
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
  if (ArrayBuffer.isView(body)) {
    return new TextDecoder().decode(
      new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    );
  }
  return String(body);
}

async function readBodyAsBytes(
  body: BodyInit | null | undefined
): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  if (body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  if (typeof body === "string") return new TextEncoder().encode(body);
  return new Uint8Array(0);
}

export function installDemoFetchInterceptor(store: DemoReplayStore): void {
  if (typeof window === "undefined" || window.__REPLAY_KIT_DEMO_INSTALLED__) {
    return;
  }
  window.__REPLAY_KIT_DEMO_INSTALLED__ = true;

  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const url = new URL(rawUrl, window.location.href);
    const markerIdx = url.pathname.indexOf("/__demo_api/");
    if (markerIdx === -1) {
      return nativeFetch(input, init);
    }

    const apiPath = url.pathname.slice(markerIdx + "/__demo_api".length);
    const method = (
      init?.method ??
      (typeof input === "object" && "method" in input ? input.method : "GET")
    ).toUpperCase();

    if (apiPath === "/replays/heatmap" && method === "POST") {
      const text = await readBodyAsText(init?.body);
      const res = store.ingestHeatmap(text);
      if ("error" in res) return jsonRes({ error: res.error }, res.status);
      return jsonRes(res, 202);
    }

    if (apiPath === "/replays/chunk" && method === "POST") {
      const m = url.searchParams.get("m") || "";
      const bytes = await readBodyAsBytes(init?.body);
      const res = store.ingestChunk(m, bytes);
      if ("error" in res) return jsonRes({ error: res.error }, res.status);
      return jsonRes(res, 202);
    }

    if (apiPath === "/internal/replays" && method === "GET") {
      return jsonRes(store.listReplays(url.searchParams), 200);
    }

    if (apiPath.startsWith("/internal/replays/")) {
      const sessionId = decodeURIComponent(
        apiPath.slice("/internal/replays/".length)
      );
      if (method === "GET") {
        const detail = store.getReplayDetail(sessionId);
        if (!detail) return jsonRes({ error: "not_found" }, 404);
        return jsonRes(detail, 200);
      }
      if (method === "DELETE") {
        const ok = store.deleteReplay(sessionId);
        if (!ok) return jsonRes({ error: "not_found" }, 404);
        return jsonRes({ ok: true, deleted: sessionId }, 200);
      }
    }

    if (apiPath === "/internal/heatmaps" && method === "GET") {
      return jsonRes(store.getHeatmapSummary(url.searchParams), 200);
    }

    return jsonRes({ error: "not_found" }, 404);
  };

  if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    const nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (urlArg: string | URL, data?: BodyInit | null): boolean => {
      const url = new URL(String(urlArg), window.location.href);
      const markerIdx = url.pathname.indexOf("/__demo_api/");
      if (markerIdx === -1) {
        return nativeBeacon(urlArg, data);
      }
      const apiPath = url.pathname.slice(markerIdx + "/__demo_api".length);
      if (apiPath === "/replays/heatmap") {
        void readBodyAsText(data).then((text) => {
          store.ingestHeatmap(text);
        });
        return true;
      }
      if (apiPath === "/replays/chunk") {
        const m = url.searchParams.get("m") || "";
        void readBodyAsBytes(data).then((bytes) => {
          store.ingestChunk(m, bytes);
        });
        return true;
      }
      return false;
    };
  }
}

export { DEFAULT_FUNNEL_STAGES };
