import crypto from "node:crypto";
import {
  DEFAULT_ALLOWED_QUERY_PARAMS,
  DEFAULT_FUNNEL_STAGES,
  SESSION_REPLAY_LIMITS,
  SESSION_REPLAY_RETENTION_DAYS,
  redactPiiText,
  sanitizeReplayUrl,
  type ChunkMetaInput,
  type FunnelOverviewQuery,
  type FunnelOverviewResult,
  type HeatmapBatchInput,
  type HeatmapClickCluster,
  type HeatmapQuery,
  type HeatmapSectionStat,
  type HeatmapSummaryResult,
  type McpInspectReplayResult,
  type ReplayDetailResult,
  type ReplayInAppBrowser,
  type ReplayListQuery,
  type ReplaySessionRow,
  type SessionReplayMarker,
} from "../core";
import {
  extractApiKey,
  verifyStaticApiKey,
  type HeaderBag,
  type StaticKeyVerificationResult,
} from "./auth";
import { resolveTableNames, type ReplayTableNames } from "./ddl";
import {
  ReplayStorage,
  type Queryable,
  type ReplayR2Config,
} from "./storage";

const DAY_MS = 24 * 60 * 60 * 1000;
const IDLE_GAP_MS = 4_000;
const USER_ACTIVITY_SOURCES = new Set([1, 2, 3, 5, 6, 7]);
const SAFE_STAGE_RE = /^[a-z0-9_:-]{1,64}$/;
const PURGE_R2_CONCURRENCY = 8;

function scrubOptTag(raw: string | null | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return redactPiiText(trimmed).slice(0, maxLen);
}

export interface ReplayServiceConfig {
  db: Queryable;
  /** Table name prefix (e.g. "app_"). Required in shared databases. */
  tablePrefix?: string;
  /** Optional PostgreSQL schema (e.g. "public"). Omit for search_path default. */
  schema?: string | null;
  /** Public canonical site origin used in clickable MCP replay/heatmap links. */
  siteOrigin: string;
  /** Origins accepted for public web ingest endpoints. */
  allowedOrigins?: readonly string[];
  /** Ordered funnel stage names from first touch to conversion. */
  funnelStages?: readonly string[];
  /** Optional canonical tracked paths advertised to MCP and validated on ingest. */
  trackedPaths?: readonly string[];
  /** Allow paths outside `trackedPaths` (default true if trackedPaths omitted). */
  allowUnlistedPaths?: boolean;
  /** Retention window in days (default 30). */
  retentionDays?: number;
  /** Dynamic kill-switch predicate for public ingest. Default checks SESSION_REPLAY_ENABLED !== "0"/"false". */
  enabled?: () => boolean;
  /** Optional dedicated private R2 bucket config (never a public bucket). */
  r2?: ReplayR2Config;
  /** Env var name holding the static MCP API key (default INTERNAL_REPLAYS_MCP_KEY). */
  mcpKeyEnvVar?: string;
  /** Explicit static key override (useful in tests). */
  mcpKey?: string | null;
  /** Optional wrapper around every DB call (e.g. RLS service_role claim wrapper). */
  wrapDbCall?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Allow native clients sending `x-replay-platform` without Origin header. */
  allowNativeClients?: boolean;
  /** Optional client header key checked for native ingest (`x-replay-client-key`). */
  mobileClientKey?: string | null;
  /** Path to internal replays dashboard (default "/internal/replays"). */
  replaysPath?: string;
  /** Path to internal heatmaps dashboard (default "/internal/heatmaps"). */
  heatmapsPath?: string;
  /** Query parameters preserved in sanitized URLs. */
  allowedQueryParams?: ReadonlySet<string>;
  /** Optional hook to scrub/anonymize sensitive path segments (e.g. stripping IDs from `/chat/<id>`). */
  sanitizePath?: (urlOrPath: string) => string;
  /** Environment object (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
}

export interface IngestContext {
  country: string | null;
  inAppBrowser: ReplayInAppBrowser | null;
}

function roundPct(n: number, d: number): number {
  if (d <= 0) return 0;
  return Math.round((n / d) * 1000) / 10;
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

function friendlyLabel(
  targetKey: string | null,
  sectionKey: string | null
): string {
  if (!targetKey) return sectionKey || "Page";
  // Keep the developer's own id as written, so it can be searched for in the codebase
  // and matches what the dashboards show.
  const m = targetKey.match(/\[data-track-id="([^"]+)"\]/);
  if (m?.[1]) return m[1];
  return redactPiiText(targetKey).slice(0, 80);
}

function buildStageRankSql(col: string, stages: readonly string[]): string {
  const cases = stages.map((stage, i) => {
    if (!SAFE_STAGE_RE.test(stage)) {
      throw new Error(`Invalid funnel stage name: "${stage}"`);
    }
    return `WHEN '${stage}' THEN ${i}`;
  });
  return `CASE ${col} ${cases.join(" ")} ELSE 0 END`;
}

function mapSessionRow(r: Record<string, any>): ReplaySessionRow {
  return {
    id: String(r.id),
    sessionId: String(r.session_id),
    path: String(r.path),
    platform: (r.platform || "web") as ReplaySessionRow["platform"],
    locale: r.locale ?? null,
    buildId: String(r.build_id ?? "web"),
    variant: r.variant ?? null,
    utmSource: r.utm_source ?? null,
    utmMedium: r.utm_medium ?? null,
    utmCampaign: r.utm_campaign ?? null,
    utmContent: r.utm_content ?? null,
    utmTerm: r.utm_term ?? null,
    deviceType: r.device_type,
    inAppBrowser: r.in_app_browser ?? null,
    viewportW: Number(r.viewport_w),
    viewportH: Number(r.viewport_h),
    country: r.country ?? null,
    durationMs: Number(r.duration_ms),
    maxScrollPct: Number(r.max_scroll_pct),
    clickCount: Number(r.click_count),
    rageClickCount: Number(r.rage_click_count),
    deadClickCount: Number(r.dead_click_count),
    ctaClicked: Boolean(r.cta_clicked),
    ctaLabel: r.cta_label ?? null,
    furthestStage: String(r.furthest_stage ?? "entry"),
    lastPath: r.last_path ?? null,
    hasReplay: Boolean(r.has_replay),
    chunkCount: Number(r.chunk_count),
    totalBytes: Number(r.total_bytes),
    storageBackend: String(r.storage_backend ?? "postgres"),
    r2DatePrefix: String(r.r2_date_prefix ?? ""),
    startedAt: new Date(r.started_at).toISOString(),
    lastSeenAt: new Date(r.last_seen_at).toISOString(),
  };
}

export class ReplayService {
  readonly tables: ReplayTableNames;
  readonly storage: ReplayStorage;
  readonly funnelStages: readonly string[];
  readonly trackedPaths: readonly string[];
  readonly allowUnlistedPaths: boolean;
  readonly siteOrigin: string;
  readonly allowedOrigins: readonly string[];
  readonly retentionDays: number;
  readonly mcpKeyEnvVar: string;
  readonly replaysPath: string;
  readonly heatmapsPath: string;
  readonly allowNativeClients: boolean;
  readonly mobileClientKey: string | null;

  private readonly db: Queryable;
  private readonly env: NodeJS.ProcessEnv;
  private readonly explicitMcpKey?: string | null;
  private readonly enabledFn: () => boolean;
  private readonly wrapDbCall: <T>(fn: () => Promise<T>) => Promise<T>;
  private readonly allowedQueryParams: ReadonlySet<string>;
  private readonly sanitizePathFn?: (urlOrPath: string) => string;
  private readonly stageRankExprExcluded: string;
  private readonly stageRankExprCurrent: string;
  private readonly stageRankMap: ReadonlyMap<string, number>;

  constructor(config: ReplayServiceConfig) {
    this.db = config.db;
    this.env = config.env ?? process.env;
    this.tables = resolveTableNames(config.tablePrefix ?? "", config.schema);
    this.storage = new ReplayStorage({
      db: this.db,
      tables: this.tables,
      r2: config.r2,
      env: this.env,
    });
    this.funnelStages =
      config.funnelStages && config.funnelStages.length > 0
        ? [...config.funnelStages]
        : [...DEFAULT_FUNNEL_STAGES];
    this.stageRankMap = new Map(
      this.funnelStages.map((stage, idx) => [stage, idx] as const)
    );
    this.trackedPaths = config.trackedPaths ? [...config.trackedPaths] : [];
    this.allowUnlistedPaths =
      config.allowUnlistedPaths ?? this.trackedPaths.length === 0;
    this.siteOrigin = config.siteOrigin.replace(/\/+$/, "");
    this.allowedOrigins =
      config.allowedOrigins && config.allowedOrigins.length > 0
        ? [...config.allowedOrigins]
        : [this.siteOrigin];
    const rawRetention = config.retentionDays ?? SESSION_REPLAY_RETENTION_DAYS;
    this.retentionDays =
      typeof rawRetention === "number" && Number.isFinite(rawRetention)
        ? Math.max(1, Math.min(3650, Math.round(rawRetention)))
        : SESSION_REPLAY_RETENTION_DAYS;
    this.mcpKeyEnvVar = config.mcpKeyEnvVar ?? "INTERNAL_REPLAYS_MCP_KEY";
    this.explicitMcpKey = config.mcpKey;
    this.replaysPath = config.replaysPath ?? "/internal/replays";
    this.heatmapsPath = config.heatmapsPath ?? "/internal/heatmaps";
    this.allowNativeClients = config.allowNativeClients ?? false;
    this.mobileClientKey = config.mobileClientKey ?? null;
    this.allowedQueryParams =
      config.allowedQueryParams ?? DEFAULT_ALLOWED_QUERY_PARAMS;
    this.sanitizePathFn = config.sanitizePath;
    this.wrapDbCall = config.wrapDbCall ?? ((fn) => fn());
    this.enabledFn =
      config.enabled ??
      (() => {
        const flag = this.env.SESSION_REPLAY_ENABLED?.trim().toLowerCase();
        if (flag === "0" || flag === "false") return false;
        return true;
      });
    this.stageRankExprExcluded = buildStageRankSql(
      "EXCLUDED.furthest_stage",
      this.funnelStages
    );
    this.stageRankExprCurrent = buildStageRankSql(
      `${this.tables.qualifiedReplay}.furthest_stage`,
      this.funnelStages
    );
  }

  isEnabled(): boolean {
    return this.enabledFn();
  }

  isAllowedPath(path: string): boolean {
    if (this.allowUnlistedPaths) return true;
    return this.trackedPaths.includes(path);
  }

  verifyMcpKey(headers: HeaderBag): StaticKeyVerificationResult {
    const expected =
      this.explicitMcpKey !== undefined
        ? this.explicitMcpKey
        : this.env[this.mcpKeyEnvVar];
    return verifyStaticApiKey(extractApiKey(headers), expected, this.mcpKeyEnvVar);
  }

  private computeExpiry(now: Date): Date {
    return new Date(now.getTime() + this.retentionDays * DAY_MS);
  }

  async ingestHeatmapBatch(
    batch: HeatmapBatchInput,
    ctx: IngestContext
  ): Promise<{ acceptedEvents: number }> {
    return this.wrapDbCall(async () => {
      const now = new Date();
      const expiresAt = this.computeExpiry(now);
      const datePrefix = now.toISOString().slice(0, 10);
      const cleanVariant = scrubOptTag(batch.variant, 64);
      const cleanUtmSource = scrubOptTag(batch.utmSource, 80);
      const cleanUtmMedium = scrubOptTag(batch.utmMedium, 80);
      const cleanUtmCampaign = scrubOptTag(batch.utmCampaign, 80);
      const cleanUtmContent = scrubOptTag(batch.utmContent, 80);
      const cleanUtmTerm = scrubOptTag(batch.utmTerm, 80);
      const cleanCtaLabel = scrubOptTag(batch.ctaLabel, 120);
      const sanitizedLast = batch.lastPath
        ? sanitizeReplayUrl(
            batch.lastPath,
            this.allowedQueryParams,
            this.siteOrigin
          )
        : batch.path;
      const cleanLastPath = (
        this.sanitizePathFn ? this.sanitizePathFn(sanitizedLast) : sanitizedLast
      ).slice(0, 160);
      const stage = this.stageRankMap.has(batch.furthestStage)
        ? batch.furthestStage
        : this.funnelStages[0];

      await this.db.query(
        `INSERT INTO ${this.tables.qualifiedReplay} (
          id, session_id, path, platform, locale, build_id, variant,
          utm_source, utm_medium, utm_campaign, utm_content, utm_term,
          device_type, in_app_browser, viewport_w, viewport_h, country,
          duration_ms, max_scroll_pct, click_count, rage_click_count, dead_click_count,
          cta_clicked, cta_label, furthest_stage, last_path,
          storage_backend, r2_date_prefix, started_at, last_seen_at, expires_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16, $17,
          $18, $19, $20, $21, $22,
          $23, $24, $25, $26,
          $27, $28, $31, $29, $30
        )
        ON CONFLICT (session_id) DO UPDATE SET
          started_at = LEAST(${this.tables.qualifiedReplay}.started_at, EXCLUDED.started_at),
          duration_ms = GREATEST(${this.tables.qualifiedReplay}.duration_ms, EXCLUDED.duration_ms),
          max_scroll_pct = GREATEST(${this.tables.qualifiedReplay}.max_scroll_pct, EXCLUDED.max_scroll_pct),
          click_count = GREATEST(${this.tables.qualifiedReplay}.click_count, EXCLUDED.click_count),
          rage_click_count = GREATEST(${this.tables.qualifiedReplay}.rage_click_count, EXCLUDED.rage_click_count),
          dead_click_count = GREATEST(${this.tables.qualifiedReplay}.dead_click_count, EXCLUDED.dead_click_count),
          cta_clicked = ${this.tables.qualifiedReplay}.cta_clicked OR EXCLUDED.cta_clicked,
          cta_label = COALESCE(${this.tables.qualifiedReplay}.cta_label, EXCLUDED.cta_label),
          furthest_stage = CASE
            WHEN ${this.stageRankExprExcluded} > ${this.stageRankExprCurrent}
            THEN EXCLUDED.furthest_stage
            ELSE ${this.tables.qualifiedReplay}.furthest_stage
          END,
          last_path = COALESCE(EXCLUDED.last_path, ${this.tables.qualifiedReplay}.last_path),
          country = COALESCE(${this.tables.qualifiedReplay}.country, EXCLUDED.country),
          in_app_browser = COALESCE(${this.tables.qualifiedReplay}.in_app_browser, EXCLUDED.in_app_browser),
          last_seen_at = EXCLUDED.last_seen_at,
          expires_at = EXCLUDED.expires_at`,
        [
          crypto.randomUUID(),
          batch.sessionId,
          batch.path,
          batch.platform,
          batch.locale ?? null,
          batch.buildId,
          cleanVariant,
          cleanUtmSource,
          cleanUtmMedium,
          cleanUtmCampaign,
          cleanUtmContent,
          cleanUtmTerm,
          batch.deviceType,
          ctx.inAppBrowser,
          batch.viewportW,
          batch.viewportH,
          ctx.country,
          batch.durationMs,
          batch.maxScrollPct,
          batch.clickCount,
          batch.rageClickCount,
          batch.deadClickCount,
          batch.ctaClicked,
          cleanCtaLabel,
          stage,
          cleanLastPath,
          this.storage.activeBackend(),
          datePrefix,
          now,
          expiresAt,
          // Keep the earliest estimate across both upload paths: retries and
          // network delay can move receipt later than the first navigation.
          new Date(now.getTime() - batch.durationMs),
        ]
      );

      if (batch.events.length === 0) {
        return { acceptedEvents: 0 };
      }

      const values: unknown[] = [];
      const placeholders: string[] = [];
      let idx = 1;
      for (const ev of batch.events) {
        let rawTarget = ev.targetKey ?? null;
        if (rawTarget && ev.kind === "navigation") {
          rawTarget = sanitizeReplayUrl(
            rawTarget,
            this.allowedQueryParams,
            this.siteOrigin
          );
          if (this.sanitizePathFn) {
            rawTarget = this.sanitizePathFn(rawTarget);
          }
        }
        const cleanTarget = rawTarget
          ? redactPiiText(rawTarget).slice(0, 240)
          : null;
        const cleanSection = ev.sectionKey
          ? redactPiiText(ev.sectionKey).slice(0, 80)
          : null;
        placeholders.push(
          `($${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++}, $${idx++})`
        );
        values.push(
          crypto.randomUUID(),
          batch.sessionId,
          batch.path,
          batch.platform,
          batch.buildId,
          batch.deviceType,
          cleanUtmCampaign,
          cleanUtmContent,
          ev.kind,
          cleanTarget,
          cleanSection,
          ev.relX ?? null,
          ev.relY ?? null,
          ev.pageXRatio ?? null,
          ev.pageY ?? null,
          ev.scrollPct ?? null,
          ev.dwellMs ?? null,
          typeof ev.tMs === "number"
            ? new Date(
                now.getTime() -
                  Math.max(0, batch.durationMs - Math.min(ev.tMs, batch.durationMs))
              )
            : now,
          expiresAt
        );
      }

      await this.db.query(
        `INSERT INTO ${this.tables.qualifiedHeatmap} (
          id, session_id, path, platform, build_id, viewport_bucket, utm_campaign, utm_content,
          kind, target_key, section_key, rel_x, rel_y, page_x_ratio, page_y,
          scroll_pct, dwell_ms, created_at, expires_at
        ) VALUES ${placeholders.join(", ")}`,
        values
      );

      return { acceptedEvents: batch.events.length };
    });
  }

  async ingestReplayChunk(
    meta: ChunkMetaInput,
    compressed: Buffer,
    ctx: IngestContext
  ): Promise<{
    accepted: boolean;
    reason?: string;
    totalBytes?: number;
    chunkCount?: number;
  }> {
    return this.wrapDbCall(async () => {
      const now = new Date();
      const expiresAt = this.computeExpiry(now);
      const datePrefix = now.toISOString().slice(0, 10);
      const cleanVariant = scrubOptTag(meta.variant, 64);
      const cleanUtmSource = scrubOptTag(meta.utmSource, 80);
      const cleanUtmMedium = scrubOptTag(meta.utmMedium, 80);
      const cleanUtmCampaign = scrubOptTag(meta.utmCampaign, 80);
      const cleanUtmContent = scrubOptTag(meta.utmContent, 80);
      const cleanUtmTerm = scrubOptTag(meta.utmTerm, 80);
      const cleanCtaLabel = scrubOptTag(meta.ctaLabel, 120);
      const sanitizedLast = meta.lastPath
        ? sanitizeReplayUrl(
            meta.lastPath,
            this.allowedQueryParams,
            this.siteOrigin
          )
        : meta.path;
      const cleanLastPath = (
        this.sanitizePathFn ? this.sanitizePathFn(sanitizedLast) : sanitizedLast
      ).slice(0, 160);
      const stage = this.stageRankMap.has(meta.furthestStage)
        ? meta.furthestStage
        : this.funnelStages[0];
      const backend = this.storage.activeBackend();

      const { rows } = await this.db.query<{
        r2_date_prefix: string;
        total_bytes: number;
        chunk_count: number;
        storage_backend: string;
      }>(
        `INSERT INTO ${this.tables.qualifiedReplay} (
          id, session_id, path, platform, locale, build_id, variant,
          utm_source, utm_medium, utm_campaign, utm_content, utm_term,
          device_type, in_app_browser, viewport_w, viewport_h, country,
          duration_ms, max_scroll_pct, click_count, rage_click_count, dead_click_count,
          cta_clicked, cta_label, furthest_stage, last_path,
          has_replay, storage_backend, r2_date_prefix, started_at, last_seen_at, expires_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16, $17,
          $18, $19, $20, $21, $22,
          $23, $24, $25, $26,
          false, $27, $28, $31, $29, $30
        )
        ON CONFLICT (session_id) DO UPDATE SET
          started_at = LEAST(${this.tables.qualifiedReplay}.started_at, EXCLUDED.started_at),
          duration_ms = GREATEST(${this.tables.qualifiedReplay}.duration_ms, EXCLUDED.duration_ms),
          max_scroll_pct = GREATEST(${this.tables.qualifiedReplay}.max_scroll_pct, EXCLUDED.max_scroll_pct),
          click_count = GREATEST(${this.tables.qualifiedReplay}.click_count, EXCLUDED.click_count),
          rage_click_count = GREATEST(${this.tables.qualifiedReplay}.rage_click_count, EXCLUDED.rage_click_count),
          dead_click_count = GREATEST(${this.tables.qualifiedReplay}.dead_click_count, EXCLUDED.dead_click_count),
          cta_clicked = ${this.tables.qualifiedReplay}.cta_clicked OR EXCLUDED.cta_clicked,
          cta_label = COALESCE(${this.tables.qualifiedReplay}.cta_label, EXCLUDED.cta_label),
          furthest_stage = CASE
            WHEN ${this.stageRankExprExcluded} > ${this.stageRankExprCurrent}
            THEN EXCLUDED.furthest_stage
            ELSE ${this.tables.qualifiedReplay}.furthest_stage
          END,
          last_path = COALESCE(EXCLUDED.last_path, ${this.tables.qualifiedReplay}.last_path),
          country = COALESCE(${this.tables.qualifiedReplay}.country, EXCLUDED.country),
          in_app_browser = COALESCE(${this.tables.qualifiedReplay}.in_app_browser, EXCLUDED.in_app_browser),
          last_seen_at = EXCLUDED.last_seen_at,
          expires_at = EXCLUDED.expires_at
        RETURNING r2_date_prefix, total_bytes, chunk_count, storage_backend`,
        [
          crypto.randomUUID(),
          meta.sessionId,
          meta.path,
          meta.platform,
          meta.locale ?? null,
          meta.buildId,
          cleanVariant,
          cleanUtmSource,
          cleanUtmMedium,
          cleanUtmCampaign,
          cleanUtmContent,
          cleanUtmTerm,
          meta.deviceType,
          ctx.inAppBrowser,
          meta.viewportW,
          meta.viewportH,
          ctx.country,
          meta.durationMs,
          meta.maxScrollPct,
          meta.clickCount,
          meta.rageClickCount,
          meta.deadClickCount,
          meta.ctaClicked,
          cleanCtaLabel,
          stage,
          cleanLastPath,
          backend,
          datePrefix,
          now,
          expiresAt,
          // Chunks can arrive before the first heatmap. Only backdate the
          // session start, never the storage prefix, last sighting or expiry.
          new Date(now.getTime() - meta.durationMs),
        ]
      );

      const row = rows[0];
      if (
        !row ||
        Number(row.chunk_count) >= SESSION_REPLAY_LIMITS.maxChunksPerSession ||
        Number(row.total_bytes) + compressed.length >
          SESSION_REPLAY_LIMITS.maxSessionCompressedBytes
      ) {
        return { accepted: false, reason: "session_cap_reached" };
      }

      await this.storage.putChunk({
        sessionId: meta.sessionId,
        datePrefix: row.r2_date_prefix,
        seq: meta.seq,
        compressed,
      });

      const updated = await this.db.query<{
        chunk_count: number;
        total_bytes: number;
      }>(
        `UPDATE ${this.tables.qualifiedReplay}
         SET chunk_count = GREATEST(chunk_count, $2),
             total_bytes = LEAST($5, total_bytes + $3),
             has_replay = true,
             last_seen_at = $4
         WHERE session_id = $1
         RETURNING chunk_count, total_bytes`,
        [
          meta.sessionId,
          meta.seq + 1,
          compressed.length,
          now,
          SESSION_REPLAY_LIMITS.maxSessionCompressedBytes,
        ]
      );

      return {
        accepted: true,
        chunkCount:
          Number(updated.rows[0]?.chunk_count ?? Number(row.chunk_count) + 1),
        totalBytes:
          Number(
            updated.rows[0]?.total_bytes ??
              Number(row.total_bytes) + compressed.length
          ),
      };
    });
  }

  async listReplays(query: ReplayListQuery): Promise<{
    sessions: ReplaySessionRow[];
    total: number;
    campaigns: string[];
  }> {
    return this.wrapDbCall(async () => {
      const since = new Date(Date.now() - query.days * DAY_MS);
      const where: string[] = ["started_at >= $1", "expires_at > now()"];
      const params: unknown[] = [since];
      let idx = 2;

      if (query.path) {
        where.push(`path = $${idx++}`);
        params.push(query.path);
      }
      if (query.deviceType) {
        where.push(`device_type = $${idx++}`);
        params.push(query.deviceType);
      }
      if (query.platform) {
        where.push(`platform = $${idx++}`);
        params.push(query.platform);
      }
      if (query.utmCampaign) {
        where.push(`utm_campaign = $${idx++}`);
        params.push(query.utmCampaign);
      }
      if (query.rageOnly) {
        where.push("rage_click_count > 0");
      }
      if (query.hasReplayOnly) {
        where.push("has_replay = true");
      }
      if (query.inAppOnly) {
        where.push("in_app_browser IS NOT NULL");
      }

      if (query.stage && query.stage !== "all") {
        if (query.stage === "dropped_after_entry") {
          where.push(`furthest_stage = $${idx++}`);
          params.push(this.funnelStages[0]);
        } else if (query.stage.startsWith("dropped_at_")) {
          const targetStage = query.stage.slice("dropped_at_".length);
          where.push(`furthest_stage = $${idx++}`);
          params.push(targetStage);
        } else {
          where.push(`furthest_stage = $${idx++}`);
          params.push(query.stage);
        }
      }

      const orderBy =
        query.sort === "longest"
          ? "duration_ms DESC, started_at DESC"
          : query.sort === "most_clicks"
            ? "click_count DESC, started_at DESC"
            : query.sort === "most_rage"
              ? "rage_click_count DESC, dead_click_count DESC, started_at DESC"
              : query.sort === "deepest_scroll"
                ? "max_scroll_pct DESC, started_at DESC"
                : "started_at DESC";

      const whereSql = where.join(" AND ");

      const [countRes, rowsRes, campsRes] = await Promise.all([
        this.db.query<{ total: string }>(
          `SELECT count(*)::text AS total FROM ${this.tables.qualifiedReplay} WHERE ${whereSql}`,
          params
        ),
        this.db.query<Record<string, any>>(
          `SELECT * FROM ${this.tables.qualifiedReplay}
           WHERE ${whereSql}
           ORDER BY ${orderBy}
           LIMIT $${idx++} OFFSET $${idx++}`,
          [...params, query.limit, query.offset]
        ),
        this.db.query<{ utm_campaign: string }>(
          `SELECT DISTINCT utm_campaign FROM ${this.tables.qualifiedReplay}
           WHERE started_at >= $1 AND utm_campaign IS NOT NULL AND utm_campaign <> ''
           ORDER BY utm_campaign ASC LIMIT 50`,
          [since]
        ),
      ]);

      return {
        sessions: rowsRes.rows.map(mapSessionRow),
        total: Number(countRes.rows[0]?.total ?? 0),
        campaigns: campsRes.rows.map((r) => r.utm_campaign),
      };
    });
  }

  async getReplayDetail(sessionId: string): Promise<ReplayDetailResult | null> {
    return this.wrapDbCall(async () => {
      const { rows } = await this.db.query<Record<string, any>>(
        `SELECT * FROM ${this.tables.qualifiedReplay} WHERE session_id = $1 AND expires_at > now()`,
        [sessionId]
      );
      if (rows.length === 0) return null;
      const session = mapSessionRow(rows[0]);

      const [markersRes, events] = await Promise.all([
        this.db.query<Record<string, any>>(
          `SELECT id, kind, target_key, section_key, rel_x, rel_y, page_x_ratio, page_y, scroll_pct, dwell_ms, created_at
           FROM ${this.tables.qualifiedHeatmap}
           WHERE session_id = $1
           ORDER BY created_at ASC
           LIMIT 300`,
          [sessionId]
        ),
        session.hasReplay
          ? this.storage.readEvents({
              sessionId: session.sessionId,
              datePrefix: session.r2DatePrefix,
              storageBackend: session.storageBackend,
            })
          : Promise.resolve([]),
      ]);

      const markers: SessionReplayMarker[] = markersRes.rows.map((m) => ({
        id: String(m.id),
        kind: String(m.kind),
        targetKey: m.target_key ?? null,
        sectionKey: m.section_key ?? null,
        relX: m.rel_x !== null && m.rel_x !== undefined ? Number(m.rel_x) : null,
        relY: m.rel_y !== null && m.rel_y !== undefined ? Number(m.rel_y) : null,
        pageXRatio:
          m.page_x_ratio !== null && m.page_x_ratio !== undefined
            ? Number(m.page_x_ratio)
            : null,
        pageY: m.page_y !== null && m.page_y !== undefined ? Number(m.page_y) : null,
        scrollPct:
          m.scroll_pct !== null && m.scroll_pct !== undefined
            ? Number(m.scroll_pct)
            : null,
        dwellMs:
          m.dwell_ms !== null && m.dwell_ms !== undefined
            ? Number(m.dwell_ms)
            : null,
        createdAt: new Date(m.created_at).toISOString(),
      }));

      return { session, markers, events };
    });
  }

  async deleteReplay(sessionId: string): Promise<boolean> {
    return this.wrapDbCall(async () => {
      const { rows } = await this.db.query<{
        r2_date_prefix: string;
        storage_backend: string;
      }>(
        `DELETE FROM ${this.tables.qualifiedReplay} WHERE session_id = $1 RETURNING r2_date_prefix, storage_backend`,
        [sessionId]
      );
      if (rows.length === 0) return false;
      const cleanupTasks: Array<Promise<unknown>> = [
        this.db.query(
          `DELETE FROM ${this.tables.qualifiedHeatmap} WHERE session_id = $1`,
          [sessionId]
        ),
      ];
      if (rows[0].storage_backend === "r2") {
        cleanupTasks.push(
          this.storage.deleteR2Chunks({
            sessionId,
            datePrefix: rows[0].r2_date_prefix,
          })
        );
      }
      await Promise.all(cleanupTasks);
      return true;
    });
  }

  async getHeatmapSummary(query: HeatmapQuery): Promise<HeatmapSummaryResult> {
    return this.wrapDbCall(async () => {
      const since = new Date(Date.now() - query.days * DAY_MS);
      const sWhere = ["path = $1", "started_at >= $2", "expires_at > now()"];
      const sParams: unknown[] = [query.path, since];
      const eWhere = ["path = $1", "created_at >= $2", "expires_at > now()"];
      const eParams: unknown[] = [query.path, since];

      if (query.viewportBucket) {
        sWhere.push(`device_type = $${sParams.length + 1}`);
        sParams.push(query.viewportBucket);
        eWhere.push(`viewport_bucket = $${eParams.length + 1}`);
        eParams.push(query.viewportBucket);
      }
      if (query.platform) {
        sWhere.push(`platform = $${sParams.length + 1}`);
        sParams.push(query.platform);
        eWhere.push(`platform = $${eParams.length + 1}`);
        eParams.push(query.platform);
      }
      if (query.utmCampaign) {
        sWhere.push(`utm_campaign = $${sParams.length + 1}`);
        sParams.push(query.utmCampaign);
        eWhere.push(`utm_campaign = $${eParams.length + 1}`);
        eParams.push(query.utmCampaign);
      }

      const pointerKinds = "('click', 'rage_click', 'dead_click', 'tap', 'rage_tap')";

      const [sessionsRes, clustersRes, pointsRes, sectionsRes] =
        await Promise.all([
          this.db.query<Record<string, any>>(
            `SELECT max_scroll_pct, viewport_h, click_count, rage_click_count, dead_click_count
             FROM ${this.tables.qualifiedReplay}
             WHERE ${sWhere.join(" AND ")}
             LIMIT 10000`,
            sParams
          ),
          this.db.query<Record<string, any>>(
            `SELECT
               COALESCE(target_key, section_key, 'page') AS target_key,
               MAX(section_key) AS section_key,
               COUNT(*) FILTER (WHERE kind IN ${pointerKinds})::int AS clicks,
               COUNT(*) FILTER (WHERE kind IN ('rage_click', 'rage_tap'))::int AS rage_clicks,
               COUNT(*) FILTER (WHERE kind = 'dead_click')::int AS dead_clicks,
               COALESCE(AVG(rel_x), 0.5)::double precision AS avg_rel_x,
               COALESCE(AVG(rel_y), 0.5)::double precision AS avg_rel_y,
               COALESCE(AVG(page_x_ratio), 0.5)::double precision AS avg_page_x_ratio,
               COALESCE(AVG(page_y), 0)::double precision AS avg_page_y
             FROM ${this.tables.qualifiedHeatmap}
             WHERE ${eWhere.join(" AND ")}
               AND kind IN ${pointerKinds}
             GROUP BY COALESCE(target_key, section_key, 'page')
             ORDER BY clicks DESC
             LIMIT 60`,
            eParams
          ),
          this.db.query<Record<string, any>>(
            `SELECT kind, target_key, rel_x, rel_y, page_x_ratio, page_y
             FROM ${this.tables.qualifiedHeatmap}
             WHERE ${eWhere.join(" AND ")}
               AND kind IN ${pointerKinds}
             ORDER BY created_at DESC
             LIMIT 2000`,
            eParams
          ),
          this.db.query<Record<string, any>>(
            `SELECT
               section_key,
               COUNT(DISTINCT session_id)::int AS sessions_reached,
               COALESCE(AVG(dwell_ms), 0)::int AS avg_dwell_ms
             FROM ${this.tables.qualifiedHeatmap}
             WHERE ${eWhere.join(" AND ")}
               AND kind = 'section_view'
               AND section_key IS NOT NULL
             GROUP BY section_key
             ORDER BY sessions_reached DESC
             LIMIT 30`,
            eParams
          ),
        ]);

      const totalSessions = sessionsRes.rows.length;
      const depths = [0, 10, 25, 50, 75, 90, 100];
      const depthReached = new Array<number>(depths.length).fill(0);
      let totalClicks = 0;
      let totalRageClicks = 0;
      let totalDeadClicks = 0;
      let sumFold = 0;
      for (let i = 0; i < totalSessions; i++) {
        const s = sessionsRes.rows[i];
        totalClicks += Number(s.click_count);
        totalRageClicks += Number(s.rage_click_count);
        totalDeadClicks += Number(s.dead_click_count);
        sumFold += Number(s.viewport_h);
        const scroll = Number(s.max_scroll_pct);
        for (let d = 0; d < depths.length; d++) {
          if (scroll >= depths[d]) depthReached[d] += 1;
          else break;
        }
      }

      const scrollDepthBands = depths.map((depthPct, idx) => ({
        depthPct,
        sessionsReached: depthReached[idx],
        reachPct: roundPct(depthReached[idx], totalSessions),
      }));

      const clickClusters: HeatmapClickCluster[] = clustersRes.rows.map((r) => ({
        targetKey: String(r.target_key),
        sectionKey: r.section_key ?? null,
        clicks: Number(r.clicks),
        rageClicks: Number(r.rage_clicks),
        deadClicks: Number(r.dead_clicks),
        avgRelX: Math.round(Number(r.avg_rel_x) * 1000) / 1000,
        avgRelY: Math.round(Number(r.avg_rel_y) * 1000) / 1000,
        avgPageXRatio: Math.round(Number(r.avg_page_x_ratio) * 1000) / 1000,
        avgPageY: Math.round(Number(r.avg_page_y)),
      }));

      const sections: HeatmapSectionStat[] = sectionsRes.rows.map((r) => {
        const reached = Number(r.sessions_reached);
        return {
          sectionKey: String(r.section_key),
          sessionsReached: reached,
          reachPct: roundPct(reached, totalSessions),
          avgDwellMs: Number(r.avg_dwell_ms),
        };
      });

      return {
        path: query.path,
        days: query.days,
        viewportBucket: query.viewportBucket ?? "all",
        platform: query.platform ?? "all",
        totalSessions,
        totalClicks,
        totalRageClicks,
        totalDeadClicks,
        avgFoldPx: totalSessions > 0 ? Math.round(sumFold / totalSessions) : 844,
        scrollDepthBands,
        clickClusters,
        points: pointsRes.rows.map((p) => ({
          kind: String(p.kind),
          targetKey: p.target_key ?? null,
          relX: p.rel_x !== null && p.rel_x !== undefined ? Number(p.rel_x) : null,
          relY: p.rel_y !== null && p.rel_y !== undefined ? Number(p.rel_y) : null,
          pageXRatio:
            p.page_x_ratio !== null && p.page_x_ratio !== undefined
              ? Number(p.page_x_ratio)
              : null,
          pageY: p.page_y !== null && p.page_y !== undefined ? Number(p.page_y) : null,
        })),
        sections,
      };
    });
  }

  async getFunnelOverview(
    input: FunnelOverviewQuery
  ): Promise<FunnelOverviewResult> {
    return this.wrapDbCall(async () => {
      const since = new Date(Date.now() - input.days * DAY_MS);
      const where = ["started_at >= $1", "expires_at > now()"];
      const params: unknown[] = [since];
      let idx = 2;

      if (input.path) {
        where.push(`path = $${idx++}`);
        params.push(input.path);
      }
      if (input.deviceType) {
        where.push(`device_type = $${idx++}`);
        params.push(input.deviceType);
      }
      if (input.platform) {
        where.push(`platform = $${idx++}`);
        params.push(input.platform);
      }
      if (input.utmCampaign) {
        where.push(`utm_campaign = $${idx++}`);
        params.push(input.utmCampaign);
      }
      if (input.inAppOnly) {
        where.push("in_app_browser IS NOT NULL");
      }

      const { rows } = await this.db.query<Record<string, any>>(
        `SELECT path, platform, device_type,
                duration_ms, max_scroll_pct, click_count, rage_click_count,
                dead_click_count, cta_clicked, furthest_stage, has_replay
         FROM ${this.tables.qualifiedReplay}
         WHERE ${where.join(" AND ")}
         ORDER BY started_at DESC
         LIMIT 10000`,
        params
      );

      const total = rows.length;
      let bounced = 0;
      let ctaClicked = 0;
      let withRage = 0;
      let withDead = 0;
      let withReplay = 0;
      const durations = new Array<number>(total);
      const scrolls = new Array<number>(total);
      const stageLen = this.funnelStages.length;
      const stageCounts = new Array<number>(stageLen).fill(0);
      const byPathMap = new Map<
        string,
        { visits: number; rage: number; stageCounts: number[] }
      >();
      const byDevice: Record<string, number> = {};
      const byPlatform: Record<string, number> = {};

      for (let i = 0; i < total; i++) {
        const r = rows[i];
        const durationMs = Number(r.duration_ms);
        const maxScroll = Number(r.max_scroll_pct);
        const clicks = Number(r.click_count);
        const rage = Number(r.rage_click_count);
        const dead = Number(r.dead_click_count);

        durations[i] = durationMs;
        scrolls[i] = maxScroll;
        if (durationMs < 5000 && clicks === 0) bounced += 1;
        if (Boolean(r.cta_clicked)) ctaClicked += 1;
        if (rage > 0) withRage += 1;
        if (dead > 0) withDead += 1;
        if (Boolean(r.has_replay)) withReplay += 1;

        const rank =
          this.stageRankMap.get(
            String(r.furthest_stage ?? this.funnelStages[0])
          ) ?? 0;
        for (let sIdx = 0; sIdx <= rank && sIdx < stageLen; sIdx++) {
          stageCounts[sIdx] += 1;
        }

        const p = String(r.path);
        let cur = byPathMap.get(p);
        if (!cur) {
          cur = {
            visits: 0,
            rage: 0,
            stageCounts: new Array<number>(stageLen).fill(0),
          };
          byPathMap.set(p, cur);
        }
        cur.visits += 1;
        if (rage > 0) cur.rage += 1;
        for (let sIdx = 0; sIdx <= rank && sIdx < stageLen; sIdx++) {
          cur.stageCounts[sIdx] += 1;
        }

        const dev = String(r.device_type || "unknown");
        byDevice[dev] = (byDevice[dev] ?? 0) + 1;
        const plat = String(r.platform || "web");
        byPlatform[plat] = (byPlatform[plat] ?? 0) + 1;
      }

      return {
        windowDays: input.days,
        totalSessions: total,
        sessionsWithReplay: withReplay,
        bounceRatePct: roundPct(bounced, total),
        ctaRatePct: roundPct(ctaClicked, total),
        rageClickSessionPct: roundPct(withRage, total),
        deadClickSessionPct: roundPct(withDead, total),
        medianDurationSec: Math.round(medianOf(durations) / 1000),
        medianMaxScrollPct: medianOf(scrolls),
        funnel: this.funnelStages.map((stage, idx) => ({
          stage,
          sessionsReached: stageCounts[idx] ?? 0,
          pctOfEntry: roundPct(stageCounts[idx] ?? 0, total),
        })),
        byPath: [...byPathMap.entries()].map(([p, v]) => {
          const pathStages: Record<string, number> = {};
          for (let sIdx = 0; sIdx < stageLen; sIdx++) {
            pathStages[this.funnelStages[sIdx]] = v.stageCounts[sIdx];
          }
          return {
            path: p,
            visits: v.visits,
            rage: v.rage,
            stageCounts: pathStages,
            heatmapUrl: `${this.siteOrigin}${this.heatmapsPath}?path=${encodeURIComponent(p)}`,
          };
        }),
        byDevice,
        byPlatform,
        replaysUrl: `${this.siteOrigin}${this.replaysPath}`,
        heatmapsUrl: `${this.siteOrigin}${this.heatmapsPath}${
          input.path ? `?path=${encodeURIComponent(input.path)}` : ""
        }`,
      };
    });
  }

  async getMcpHeatmapSummary(input: HeatmapQuery) {
    const summary = await this.getHeatmapSummary(input);
    return {
      path: summary.path,
      days: summary.days,
      viewportBucket: summary.viewportBucket,
      platform: summary.platform,
      totalSessions: summary.totalSessions,
      totalClicks: summary.totalClicks,
      totalRageClicks: summary.totalRageClicks,
      totalDeadClicks: summary.totalDeadClicks,
      avgFoldPx: summary.avgFoldPx,
      scrollDepthBands: summary.scrollDepthBands,
      topClickedElements: summary.clickClusters.slice(0, 15).map((c) => ({
        label: friendlyLabel(c.targetKey, c.sectionKey),
        selector: c.targetKey,
        section: c.sectionKey,
        clicks: c.clicks,
        rageClicks: c.rageClicks,
        deadClicks: c.deadClicks,
        shareOfClicksPct: roundPct(c.clicks, summary.totalClicks),
      })),
      sections: summary.sections.slice(0, 15),
      heatmapUrl: `${this.siteOrigin}${this.heatmapsPath}?path=${encodeURIComponent(summary.path)}`,
    };
  }

  async listMcpReplays(input: ReplayListQuery) {
    const result = await this.listReplays(input);
    return {
      total: result.total,
      campaigns: result.campaigns,
      sessions: result.sessions.map((s) => ({
        sessionId: s.sessionId,
        path: s.path,
        lastPath: s.lastPath,
        platform: s.platform,
        locale: s.locale,
        furthestStage: s.furthestStage,
        deviceType: s.deviceType,
        inAppBrowser: s.inAppBrowser,
        country: s.country,
        utmCampaign: s.utmCampaign,
        durationSec: Math.floor(s.durationMs / 1000),
        maxScrollPct: s.maxScrollPct,
        clicks: s.clickCount,
        rageClicks: s.rageClickCount,
        deadClicks: s.deadClickCount,
        ctaClicked: s.ctaClicked,
        ctaLabel: s.ctaLabel,
        hasReplay: s.hasReplay,
        startedAt: s.startedAt,
        replayUrl: `${this.siteOrigin}${this.replaysPath}?session=${encodeURIComponent(s.sessionId)}`,
      })),
    };
  }

  async inspectMcpReplay(
    sessionId: string
  ): Promise<McpInspectReplayResult | null> {
    const detail = await this.getReplayDetail(sessionId);
    if (!detail) return null;

    const { session, markers, events } = detail;
    const startMs = new Date(session.startedAt).getTime();

    const rawTimeline: Array<{ offsetMs: number; kind: string; detail: string }> = [];
    for (const m of markers) {
      const offsetMs = Math.max(0, new Date(m.createdAt).getTime() - startMs);
      if (
        m.kind === "click" ||
        m.kind === "rage_click" ||
        m.kind === "dead_click" ||
        m.kind === "tap" ||
        m.kind === "rage_tap"
      ) {
        rawTimeline.push({
          offsetMs,
          kind: m.kind,
          detail: friendlyLabel(m.targetKey, m.sectionKey),
        });
      } else if (
        m.kind === "navigation" ||
        m.kind === "screen_view" ||
        m.kind === "milestone"
      ) {
        rawTimeline.push({
          offsetMs,
          kind: m.kind,
          detail: redactPiiText(m.targetKey || m.sectionKey || m.kind),
        });
      } else if (m.kind === "section_view" && m.sectionKey) {
        rawTimeline.push({
          offsetMs,
          kind: "section_view",
          detail: `${m.sectionKey}${m.dwellMs ? ` (${Math.round(m.dwellMs / 1000)}s)` : ""}`,
        });
      }
    }

    let prevActiveTs: number | null = null;
    let idleGapCount = 0;
    for (const ev of events) {
      const rec = ev as {
        type?: number;
        timestamp?: number;
        data?: { source?: number };
      };
      if (
        rec.type === 3 &&
        typeof rec.timestamp === "number" &&
        rec.data &&
        typeof rec.data.source === "number" &&
        USER_ACTIVITY_SOURCES.has(rec.data.source)
      ) {
        if (prevActiveTs !== null && rec.timestamp - prevActiveTs >= IDLE_GAP_MS) {
          idleGapCount += 1;
          const offsetMs = Math.max(0, prevActiveTs - startMs);
          rawTimeline.push({
            offsetMs,
            kind: "idle_gap",
            detail: `Paused ${Math.round((rec.timestamp - prevActiveTs) / 1000)}s`,
          });
        }
        prevActiveTs = rec.timestamp;
      }
    }

    rawTimeline.sort((a, b) => a.offsetMs - b.offsetMs);
    const timeline = rawTimeline.slice(0, 120).map((entry) => ({
      at: formatClock(entry.offsetMs / 1000),
      kind: entry.kind,
      detail: entry.detail,
    }));

    const platformTag =
      session.platform === "web"
        ? `${session.deviceType}${session.inAppBrowser ? ` (${session.inAppBrowser} in-app)` : ""}`
        : `${session.platform} ${session.deviceType} app`;

    const narrative = [
      `${platformTag} visitor${session.country ? ` from ${session.country}` : ""}`,
      `landed on ${session.path}${session.locale ? ` (${session.locale})` : ""},`,
      `spent ${Math.round(session.durationMs / 1000)}s, scrolled to ${session.maxScrollPct}%,`,
      `made ${session.clickCount} click/tap(s) (${session.rageClickCount} rage, ${session.deadClickCount} dead),`,
      `reached stage "${session.furthestStage}"${session.lastPath ? ` and exited on ${session.lastPath}` : ""}.`,
    ].join(" ");

    return {
      session: {
        sessionId: session.sessionId,
        path: session.path,
        lastPath: session.lastPath,
        platform: session.platform,
        locale: session.locale,
        furthestStage: session.furthestStage,
        deviceType: session.deviceType,
        inAppBrowser: session.inAppBrowser,
        country: session.country,
        utmSource: session.utmSource,
        utmMedium: session.utmMedium,
        utmCampaign: session.utmCampaign,
        durationSec: Math.floor(session.durationMs / 1000),
        maxScrollPct: session.maxScrollPct,
        clicks: session.clickCount,
        rageClicks: session.rageClickCount,
        deadClicks: session.deadClickCount,
        ctaClicked: session.ctaClicked,
        ctaLabel: session.ctaLabel,
        hasReplay: session.hasReplay,
        rrwebEventCount: events.length,
        idleGapCount,
        startedAt: session.startedAt,
      },
      narrative,
      timeline,
      replayUrl: `${this.siteOrigin}${this.replaysPath}?session=${encodeURIComponent(session.sessionId)}`,
      heatmapUrl: `${this.siteOrigin}${this.heatmapsPath}?path=${encodeURIComponent(session.path)}`,
    };
  }

  async purgeExpiredReplays(options?: {
    sessionBatchSize?: number;
    heatmapBatchSize?: number;
    maxBatches?: number;
  }): Promise<{
    deletedSessions: number;
    deletedHeatmapEvents: number;
  }> {
    const sessionBatchSize = Math.max(
      1,
      Math.min(2000, Math.round(options?.sessionBatchSize ?? 500))
    );
    const heatmapBatchSize = Math.max(
      1,
      Math.min(20_000, Math.round(options?.heatmapBatchSize ?? 5000))
    );
    const maxBatches = Math.max(
      1,
      Math.min(100, Math.round(options?.maxBatches ?? 10))
    );

    return this.wrapDbCall(async () => {
      let deletedSessions = 0;
      let deletedHeatmapEvents = 0;

      // Batch-purge expired replay sessions so R2 objects are never orphaned and DB locks stay tiny.
      for (let batch = 0; batch < maxBatches; batch++) {
        const expired = await this.db.query<{
          session_id: string;
          r2_date_prefix: string;
          storage_backend: string;
        }>(
          `SELECT session_id, r2_date_prefix, storage_backend
           FROM ${this.tables.qualifiedReplay}
           WHERE expires_at <= now()
           ORDER BY expires_at ASC
           LIMIT $1`,
          [sessionBatchSize]
        );
        if (expired.rows.length === 0) break;

        const r2Rows = expired.rows.filter((r) => r.storage_backend === "r2");
        if (r2Rows.length > 0) {
          let idx = 0;
          const workers = Array.from(
            { length: Math.min(PURGE_R2_CONCURRENCY, r2Rows.length) },
            async () => {
              while (idx < r2Rows.length) {
                const row = r2Rows[idx++];
                await this.storage
                  .deleteR2Chunks({
                    sessionId: row.session_id,
                    datePrefix: row.r2_date_prefix,
                  })
                  .catch(() => {});
              }
            }
          );
          await Promise.all(workers);
        }

        const ids = expired.rows.map((r) => r.session_id);
        const delSessions = await this.db.query(
          `DELETE FROM ${this.tables.qualifiedReplay}
           WHERE session_id = ANY($1::text[])`,
          [ids]
        );
        deletedSessions += delSessions.rowCount ?? ids.length;
        if (expired.rows.length < sessionBatchSize) break;
      }

      // Batch-purge expired heatmap events using bounded PK subquery to prevent table locks.
      for (let batch = 0; batch < maxBatches; batch++) {
        const delEvents = await this.db.query(
          `DELETE FROM ${this.tables.qualifiedHeatmap}
           WHERE id IN (
             SELECT id FROM ${this.tables.qualifiedHeatmap}
             WHERE expires_at <= now()
             LIMIT $1
           )`,
          [heatmapBatchSize]
        );
        const count = delEvents.rowCount ?? 0;
        deletedHeatmapEvents += count;
        if (count < heatmapBatchSize) break;
      }

      return { deletedSessions, deletedHeatmapEvents };
    });
  }

  startRetentionSweeper(options?: {
    intervalMs?: number;
    initialDelayMs?: number;
    disabled?: boolean;
    onPurge?: (result: {
      deletedSessions: number;
      deletedHeatmapEvents: number;
    }) => void;
    onError?: (error: unknown) => void;
  }): { stop: () => void } {
    if (
      options?.disabled ||
      this.env.SESSION_REPLAY_RETENTION_DISABLED === "true"
    ) {
      return { stop: () => {} };
    }

    const intervalMs = options?.intervalMs ?? 6 * 60 * 60 * 1000;
    const initialDelayMs = options?.initialDelayMs ?? 60_000;
    let running = false;

    const run = async () => {
      if (running) return;
      running = true;
      try {
        const res = await this.purgeExpiredReplays();
        options?.onPurge?.(res);
      } catch (err) {
        options?.onError?.(err);
      } finally {
        running = false;
      }
    };

    const bootTimer = setTimeout(() => {
      void run();
    }, initialDelayMs);
    bootTimer.unref?.();

    const loopTimer = setInterval(() => {
      void run();
    }, intervalMs);
    loopTimer.unref?.();

    return {
      stop: () => {
        clearTimeout(bootTimer);
        clearInterval(loopTimer);
      },
    };
  }
}

export function createReplayService(
  config: ReplayServiceConfig
): ReplayService {
  return new ReplayService(config);
}
