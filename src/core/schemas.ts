import { z } from "zod";
import {
  HEATMAP_EVENT_KINDS,
  REPLAY_PLATFORMS,
  SESSION_REPLAY_LIMITS,
  VIEWPORT_BUCKETS,
} from "./constants";

const boolFlagSchema = z
  .union([z.boolean(), z.string(), z.number()])
  .transform((v) => {
    if (typeof v === "boolean") return v;
    if (typeof v === "number") return v !== 0;
    const s = v.trim().toLowerCase();
    return s === "true" || s === "1" || s === "yes";
  });

export const viewportBucketSchema = z.enum(VIEWPORT_BUCKETS);
export const replayPlatformSchema = z.enum(REPLAY_PLATFORMS);
export const heatmapEventKindSchema = z.enum(HEATMAP_EVENT_KINDS);

export const replaySessionIdSchema = z
  .string()
  .trim()
  .min(8)
  .max(80)
  .regex(/^[a-zA-Z0-9_-]+$/);

export const replayPathSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^(?:\/[^\s\x00-\x1f\x7f]*|screen:[a-zA-Z0-9_./:-]{1,140})$/);

export const replayStageSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9_:-]+$/);

export const heatmapEventItemSchema = z.object({
  kind: heatmapEventKindSchema,
  targetKey: z.string().trim().max(240).nullable().optional(),
  sectionKey: z.string().trim().max(80).nullable().optional(),
  relX: z.number().finite().min(0).max(1).nullable().optional(),
  relY: z.number().finite().min(0).max(1).nullable().optional(),
  pageXRatio: z.number().finite().min(0).max(1).nullable().optional(),
  pageY: z.number().int().min(0).max(100_000).nullable().optional(),
  scrollPct: z.number().int().min(0).max(100).nullable().optional(),
  dwellMs: z
    .number()
    .int()
    .min(0)
    .max(SESSION_REPLAY_LIMITS.maxSessionDurationMs)
    .nullable()
    .optional(),
  /**
   * When the event happened, in ms since the session started on the client.
   * Events are sent in batches, so without this every event in a batch would
   * share the batch's arrival time.
   */
  tMs: z
    .number()
    .int()
    .min(0)
    .max(SESSION_REPLAY_LIMITS.maxSessionDurationMs)
    .nullable()
    .optional(),
});

export type HeatmapEventItemInput = z.infer<typeof heatmapEventItemSchema>;

const baseSessionMetaFields = {
  sessionId: replaySessionIdSchema,
  path: replayPathSchema,
  platform: replayPlatformSchema.default("web"),
  locale: z.string().trim().min(2).max(16).nullable().optional(),
  buildId: z.string().trim().min(1).max(64).default("web"),
  variant: z.string().trim().max(64).nullable().optional(),
  utmSource: z.string().trim().max(80).nullable().optional(),
  utmMedium: z.string().trim().max(80).nullable().optional(),
  utmCampaign: z.string().trim().max(80).nullable().optional(),
  utmContent: z.string().trim().max(80).nullable().optional(),
  utmTerm: z.string().trim().max(80).nullable().optional(),
  deviceType: viewportBucketSchema,
  viewportW: z.number().int().min(200).max(10_000),
  viewportH: z.number().int().min(200).max(10_000),
  durationMs: z
    .number()
    .int()
    .min(0)
    .max(SESSION_REPLAY_LIMITS.maxSessionDurationMs)
    .default(0),
  maxScrollPct: z.number().int().min(0).max(100).default(0),
  clickCount: z.number().int().min(0).max(10_000).default(0),
  rageClickCount: z.number().int().min(0).max(1_000).default(0),
  deadClickCount: z.number().int().min(0).max(10_000).default(0),
  ctaClicked: z.boolean().default(false),
  ctaLabel: z.string().trim().max(120).nullable().optional(),
  furthestStage: replayStageSchema.default("entry"),
  lastPath: z.string().trim().max(160).nullable().optional(),
};

export const heatmapBatchSchema = z.object({
  ...baseSessionMetaFields,
  events: z
    .array(heatmapEventItemSchema)
    .max(SESSION_REPLAY_LIMITS.maxHeatmapEventsPerBatch)
    .default([]),
});

export type HeatmapBatchInput = z.infer<typeof heatmapBatchSchema>;

export const chunkMetaSchema = z.object({
  ...baseSessionMetaFields,
  seq: z
    .number()
    .int()
    .min(0)
    .max(SESSION_REPLAY_LIMITS.maxChunksPerSession - 1),
});

export type ChunkMetaInput = z.infer<typeof chunkMetaSchema>;

export const replaySortSchema = z.enum([
  "newest",
  "longest",
  "most_clicks",
  "most_rage",
  "deepest_scroll",
]);
export type ReplaySort = z.infer<typeof replaySortSchema>;

export const replayListQuerySchema = z.object({
  path: replayPathSchema.optional(),
  deviceType: viewportBucketSchema.optional(),
  platform: replayPlatformSchema.optional(),
  utmCampaign: z.string().trim().min(1).max(80).optional(),
  stage: replayStageSchema.default("all"),
  rageOnly: boolFlagSchema.optional(),
  hasReplayOnly: boolFlagSchema.optional(),
  inAppOnly: boolFlagSchema.optional(),
  days: z.coerce.number().int().min(1).max(30).default(7),
  sort: replaySortSchema.default("newest"),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(5000).default(0),
});
export type ReplayListQuery = z.infer<typeof replayListQuerySchema>;

export const heatmapQuerySchema = z.object({
  path: replayPathSchema.default("/"),
  viewportBucket: viewportBucketSchema.optional(),
  platform: replayPlatformSchema.optional(),
  utmCampaign: z.string().trim().min(1).max(80).optional(),
  days: z.coerce.number().int().min(1).max(30).default(7),
});
export type HeatmapQuery = z.infer<typeof heatmapQuerySchema>;

export const funnelOverviewQuerySchema = z.object({
  path: replayPathSchema.optional(),
  days: z.coerce.number().int().min(1).max(30).default(7),
  deviceType: viewportBucketSchema.optional(),
  platform: replayPlatformSchema.optional(),
  utmCampaign: z.string().trim().min(1).max(80).optional(),
  inAppOnly: boolFlagSchema.optional(),
});
export type FunnelOverviewQuery = z.infer<typeof funnelOverviewQuerySchema>;
