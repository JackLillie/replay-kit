export function formatDuration(ms: number): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "0:00";
  const s = Math.max(0, Math.round(ms / 1000));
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
    { value: "all", label: "All funnel stages" },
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
