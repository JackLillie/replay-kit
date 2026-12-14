export function formatDuration(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "0:00";
  // Whole seconds elapsed, the same rule the MCP answers use.
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

export function formatRelativeAge(iso: string, nowMs = Date.now()): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts) || !Number.isFinite(nowMs)) return "-";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return `${Math.floor(diffSec / 86400)}d ago`;
}

/** @deprecated The dashboards no longer colour funnel stages; kept for hosts that imported it. */
export function stageBadgeTone(stage: string): string {
  switch (stage) {
    case "paid":
      return "rk-badge-emerald";
    case "checkout":
      return "rk-badge-orange";
    case "paywall":
    case "store":
      return "rk-badge-amber";
    case "signup":
    case "first_message":
      return "rk-badge-indigo";
    case "entry":
      return "rk-badge-slate";
    default:
      return "rk-badge-sky";
  }
}

export function buildStageFilterOptions(
  funnelStages: readonly string[]
): Array<{ value: string; label: string }> {
  const opts: Array<{ value: string; label: string }> = [
    { value: "all", label: "Any stage" },
  ];
  for (let i = 0; i < funnelStages.length - 1; i++) {
    const st = funnelStages[i];
    if (i === 0) {
      opts.push({
        value: "dropped_after_entry",
        label: `Dropped after ${st}`,
      });
    } else {
      opts.push({
        value: `dropped_at_${st}`,
        label: `Dropped at ${st}`,
      });
    }
  }
  for (const st of funnelStages) {
    const nice = st.replace(/[_-]+/g, " ");
    opts.push({
      value: st,
      label: `Stage: ${nice.charAt(0).toUpperCase()}${nice.slice(1)}`,
    });
  }
  return opts;
}

/** "first_message" -> "First message". */
export function humanizeKey(key: string): string {
  const nice = String(key ?? "").replace(/[_-]+/g, " ").trim();
  return nice ? `${nice.charAt(0).toUpperCase()}${nice.slice(1)}` : "-";
}

const EVENT_LABELS: Record<string, string> = {
  click: "Click",
  tap: "Tap",
  rage_click: "Rage click",
  rage_tap: "Rage tap",
  dead_click: "Dead click",
  dead_tap: "Dead tap",
  milestone: "Funnel step",
  navigation: "Opened page",
  screen_view: "Opened screen",
  section_view: "Saw section",
  scroll: "Scrolled",
};

export function eventLabel(kind: string): string {
  return EVENT_LABELS[kind] ?? humanizeKey(kind);
}

export type EventLane = "click" | "rage" | "dead" | "page" | "step";

export function eventLane(kind: string): EventLane {
  if (kind === "rage_click" || kind === "rage_tap") return "rage";
  if (kind === "dead_click" || kind === "dead_tap") return "dead";
  if (kind === "milestone") return "step";
  if (kind === "navigation" || kind === "screen_view" || kind === "section_view") {
    return "page";
  }
  return "click";
}

/**
 * Shorten a recorded target for reading: `[data-track-id="apply-promo"]` -> `apply-promo`.
 * Anything else is a real selector and is returned unchanged.
 */
export function prettyTarget(targetKey: string | null | undefined): {
  text: string;
  isSelector: boolean;
} {
  const raw = String(targetKey ?? "").trim();
  if (!raw) return { text: "-", isSelector: false };
  const m = /^\[data-[a-z-]*id=["']?([^"'\]]+)["']?\]$/i.exec(raw);
  if (m && m[1]) return { text: m[1], isSelector: false };
  // Plain names (funnel steps, section keys) are words, not code.
  return { text: raw, isSelector: /[.#\[\]>:\s=]/.test(raw) };
}

/** Black or white, whichever reads better on the given hex colour. */
export function readableOn(hex: string | undefined): string | undefined {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m || !m[1]) return undefined;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const lum =
    0.2126 * lin(parseInt(h.slice(0, 2), 16)) +
    0.7152 * lin(parseInt(h.slice(2, 4), 16)) +
    0.0722 * lin(parseInt(h.slice(4, 6), 16));
  return lum > 0.45 ? "#14181C" : "#FFFFFF";
}

/** Ruler marks for a recording of the given length. */
export function rulerMarks(totalMs: number): number[] {
  if (!Number.isFinite(totalMs) || totalMs <= 0) return [0];
  const steps = [1000, 2000, 5000, 10000, 15000, 30000, 60000, 120000, 300000, 600000, 1800000, 3600000];
  const step = steps.find((s) => totalMs / s <= 6) ?? Math.ceil(totalMs / 6);
  const out: number[] = [];
  for (let t = 0; t <= totalMs + 1; t += step) out.push(t);
  return out;
}
