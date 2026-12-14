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
const memorySessions = new Map<string, FunnelSessionState>();

function isValidSessionState(val: unknown): val is FunnelSessionState {
  if (!val || typeof val !== "object" || Array.isArray(val)) return false;
  const s = val as Record<string, unknown>;
  return (
    typeof s.sessionId === "string" &&
    s.sessionId.length >= 8 &&
    typeof s.entryPath === "string" &&
    s.entryPath.length >= 1 &&
    typeof s.startedAtMs === "number" &&
    Number.isFinite(s.startedAtMs) &&
    typeof s.seq === "number" &&
    Number.isFinite(s.seq) &&
    typeof s.sentBytes === "number" &&
    Number.isFinite(s.sentBytes) &&
    typeof s.viewportW === "number" &&
    Number.isFinite(s.viewportW) &&
    typeof s.viewportH === "number" &&
    Number.isFinite(s.viewportH)
  );
}

export function subscribeReplayMilestones(
  listener: MilestoneListener
): () => void {
  milestoneListeners.add(listener);
  return () => {
    milestoneListeners.delete(listener);
  };
}

export function generateSessionId(): string {
  try {
    if (typeof crypto !== "undefined") {
      if (typeof crypto.randomUUID === "function") {
        return crypto.randomUUID().replace(/-/g, "");
      }
      if (typeof crypto.getRandomValues === "function") {
        const bytes = new Uint8Array(16);
        crypto.getRandomValues(bytes);
        let hex = "";
        for (let i = 0; i < bytes.length; i++) {
          hex += bytes[i].toString(16).padStart(2, "0");
        }
        return hex;
      }
    }
  } catch {
    // Fall back to timestamp + Math.random
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export function readFunnelSession(
  storageKey = DEFAULT_STORAGE_KEY
): FunnelSessionState | null {
  if (typeof window === "undefined") {
    return memorySessions.get(storageKey) ?? null;
  }
  try {
    const raw = window.sessionStorage.getItem(storageKey);
    if (!raw) return memorySessions.get(storageKey) ?? null;
    const parsed: unknown = JSON.parse(raw);
    if (!isValidSessionState(parsed)) {
      return memorySessions.get(storageKey) ?? null;
    }
    memorySessions.set(storageKey, parsed);
    return parsed;
  } catch {
    return memorySessions.get(storageKey) ?? null;
  }
}

export function writeFunnelSession(
  state: FunnelSessionState,
  storageKey = DEFAULT_STORAGE_KEY
): void {
  memorySessions.set(storageKey, state);
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore quota / private browsing / sandboxed iframe errors; memory fallback remains active
  }
}

export function clearFunnelSession(storageKey = DEFAULT_STORAGE_KEY): void {
  memorySessions.delete(storageKey);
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
  for (const fn of [...milestoneListeners]) {
    try {
      fn(name, stage);
    } catch {
      // Never break user flow
    }
  }
}
