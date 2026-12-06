import {
  DEFAULT_FUNNEL_STAGES,
  maxFunnelStage,
  type ReplayUtmTags,
  type ViewportBucket,
} from "../core";

export const DEFAULT_STORAGE_KEY = "rk_replay_funnel_v1";

export interface FunnelSessionState {
  sessionId: string;
  entryPath: string;
  locale: string;
  buildId: string;
  deviceType: ViewportBucket;
  viewportW: number;
  viewportH: number;
  utm: ReplayUtmTags;
  startedAtMs: number;
  sampledForReplay: boolean;
  seq: number;
  sentBytes: number;
  maxScrollPct: number;
  clicks: number;
  rageClicks: number;
  deadClicks: number;
  ctaClicked: boolean;
  ctaLabel: string | null;
  furthestStage: string;
  lastPath: string;
}

type MilestoneListener = (name: string, stage: string) => void;
const milestoneListeners = new Set<MilestoneListener>();

export function subscribeReplayMilestones(
  listener: MilestoneListener
): () => void {
  milestoneListeners.add(listener);
  return () => {
    milestoneListeners.delete(listener);
  };
}

export function generateSessionId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function readFunnelSession(
  storageKey = DEFAULT_STORAGE_KEY
): FunnelSessionState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FunnelSessionState;
    if (
      !parsed ||
      typeof parsed.sessionId !== "string" ||
      typeof parsed.entryPath !== "string"
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeFunnelSession(
  state: FunnelSessionState,
  storageKey = DEFAULT_STORAGE_KEY
): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore quota / private browsing errors
  }
}

export function clearFunnelSession(storageKey = DEFAULT_STORAGE_KEY): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(storageKey);
  } catch {
    // Ignore
  }
}

/**
 * Record a named funnel milestone from anywhere in the app and monotonically
 * advance `furthestStage` on the active tab session.
 */
export function markReplayMilestone(
  name: string,
  stage: string,
  options?: { storageKey?: string; funnelStages?: readonly string[] }
): void {
  const storageKey = options?.storageKey ?? DEFAULT_STORAGE_KEY;
  const stages = options?.funnelStages ?? DEFAULT_FUNNEL_STAGES;
  const cur = readFunnelSession(storageKey);
  if (cur) {
    cur.furthestStage = maxFunnelStage(cur.furthestStage, stage, stages);
    writeFunnelSession(cur, storageKey);
  }
  for (const fn of milestoneListeners) {
    try {
      fn(name, stage);
    } catch {
      // Never break user flow
    }
  }
}
