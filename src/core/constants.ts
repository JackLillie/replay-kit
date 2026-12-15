export const SESSION_REPLAY_RETENTION_DAYS = 30;

export const VIEWPORT_BUCKETS = ["mobile", "tablet", "desktop"] as const;
export type ViewportBucket = (typeof VIEWPORT_BUCKETS)[number];

export const NATIVE_REPLAY_PLATFORMS = ["ios", "android", "macos", "windows"] as const;
export const REPLAY_PLATFORMS = ["web", ...NATIVE_REPLAY_PLATFORMS] as const;
export type ReplayPlatform = (typeof REPLAY_PLATFORMS)[number];

export const HEATMAP_EVENT_KINDS = [
  "click",
  "rage_click",
  "dead_click",
  "tap",
  "rage_tap",
  "scroll",
  "section_view",
  "navigation",
  "screen_view",
  "milestone",
] as const;
export type HeatmapEventKind = (typeof HEATMAP_EVENT_KINDS)[number];

export const DEFAULT_FUNNEL_STAGES = [
  "entry",
  "engage",
  "signup",
  "paywall",
  "checkout",
  "paid",
] as const;

export const IN_APP_BROWSERS = [
  "instagram",
  "facebook",
  "tiktok",
  "snapchat",
  "linkedin",
  "x",
] as const;
export type ReplayInAppBrowser = (typeof IN_APP_BROWSERS)[number];

export const DEFAULT_EXCLUDED_PREFIXES = [
  "/internal",
  "/admin",
  "/api",
  "/auth/callback",
  "/oauth",
  "/unsubscribe",
  "/dev",
] as const;

export const HEATMAP_PREVIEW_PARAM = "__heatmap_preview";

export const SESSION_REPLAY_LIMITS = {
  maxChunkCompressedBytes: 256 * 1024,
  maxChunkDecompressedBytes: 2 * 1024 * 1024,
  maxSessionCompressedBytes: 4 * 1024 * 1024,
  maxChunksPerSession: 120,
  maxSessionDurationMs: 20 * 60 * 1000,
  maxHeatmapEventsPerBatch: 80,
  maxHeatmapEventsPerVisit: 160,
  clientFlushRawBytes: 160 * 1024,
  clientFlushIntervalMs: 10_000,
  heatmapFlushIntervalMs: 15_000,
  rageClickCount: 3,
  rageClickWindowMs: 1_000,
  rageClickRadiusPx: 30,
} as const;

export const DEFAULT_ALLOWED_QUERY_PARAMS: ReadonlySet<string> = new Set([
  "variant",
  "tab",
  "plan",
  "lang",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
]);

export const HEATMAP_VIEWPORT_PRESETS: Record<
  ViewportBucket,
  { label: string; width: number; height: number }
> = {
  mobile: { label: "Mobile (390px)", width: 390, height: 844 },
  tablet: { label: "Tablet (768px)", width: 768, height: 1024 },
  desktop: { label: "Desktop (1440px)", width: 1440, height: 900 },
};
