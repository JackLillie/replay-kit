import type {
  HeatmapEventKind,
  ReplayInAppBrowser,
  ReplayPlatform,
  ViewportBucket,
} from "./constants";

export interface ReplayUtmTags {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
}

export interface ReplaySessionRow {
  id: string;
  sessionId: string;
  path: string;
  platform: ReplayPlatform;
  locale: string | null;
  buildId: string;
  variant: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  deviceType: ViewportBucket;
  inAppBrowser: ReplayInAppBrowser | string | null;
  viewportW: number;
  viewportH: number;
  country: string | null;
  durationMs: number;
  maxScrollPct: number;
  clickCount: number;
  rageClickCount: number;
  deadClickCount: number;
  ctaClicked: boolean;
  ctaLabel: string | null;
  furthestStage: string;
  lastPath: string | null;
  hasReplay: boolean;
  chunkCount: number;
  totalBytes: number;
  storageBackend: string;
  r2DatePrefix: string;
  startedAt: string;
  lastSeenAt: string;
}

export interface SessionReplayMarker {
  id: string;
  kind: HeatmapEventKind | string;
  targetKey: string | null;
  sectionKey: string | null;
  relX: number | null;
  relY: number | null;
  pageXRatio: number | null;
  pageY: number | null;
  scrollPct: number | null;
  dwellMs: number | null;
  createdAt: string;
}

export interface ReplayDetailResult {
  session: ReplaySessionRow;
  markers: SessionReplayMarker[];
  events: unknown[];
}

export interface HeatmapClickCluster {
  targetKey: string;
  sectionKey: string | null;
  clicks: number;
  rageClicks: number;
  deadClicks: number;
  avgRelX: number;
  avgRelY: number;
  avgPageXRatio: number;
  avgPageY: number;
}

export interface HeatmapSectionStat {
  sectionKey: string;
  sessionsReached: number;
  reachPct: number;
  avgDwellMs: number;
}

export interface HeatmapPoint {
  kind: string;
  targetKey: string | null;
  relX: number | null;
  relY: number | null;
  pageXRatio: number | null;
  pageY: number | null;
}

export interface HeatmapSummaryResult {
  path: string;
  days: number;
  viewportBucket: ViewportBucket | "all";
  platform: ReplayPlatform | "all";
  totalSessions: number;
  totalClicks: number;
  totalRageClicks: number;
  totalDeadClicks: number;
  avgFoldPx: number;
  scrollDepthBands: Array<{
    depthPct: number;
    sessionsReached: number;
    reachPct: number;
  }>;
  clickClusters: HeatmapClickCluster[];
  points: HeatmapPoint[];
  sections: HeatmapSectionStat[];
}

export interface FunnelOverviewStageRow {
  stage: string;
  sessionsReached: number;
  pctOfEntry: number;
}

export interface FunnelOverviewPathRow {
  path: string;
  visits: number;
  rage: number;
  stageCounts: Record<string, number>;
  heatmapUrl: string;
}

export interface FunnelOverviewResult {
  windowDays: number;
  totalSessions: number;
  sessionsWithReplay: number;
  bounceRatePct: number;
  ctaRatePct: number;
  rageClickSessionPct: number;
  deadClickSessionPct: number;
  medianDurationSec: number;
  medianMaxScrollPct: number;
  funnel: FunnelOverviewStageRow[];
  byPath: FunnelOverviewPathRow[];
  byDevice: Record<string, number>;
  byPlatform: Record<string, number>;
  replaysUrl: string;
  heatmapsUrl: string;
}

export interface McpTimelineEntry {
  at: string;
  kind: string;
  detail: string;
}

export interface McpInspectReplayResult {
  session: {
    sessionId: string;
    path: string;
    lastPath: string | null;
    platform: ReplayPlatform;
    locale: string | null;
    furthestStage: string;
    deviceType: ViewportBucket;
    inAppBrowser: string | null;
    country: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
    durationSec: number;
    maxScrollPct: number;
    clicks: number;
    rageClicks: number;
    deadClicks: number;
    ctaClicked: boolean;
    ctaLabel: string | null;
    hasReplay: boolean;
    rrwebEventCount: number;
    idleGapCount: number;
    startedAt: string;
  };
  narrative: string;
  timeline: McpTimelineEntry[];
  replayUrl: string;
  heatmapUrl: string;
}
