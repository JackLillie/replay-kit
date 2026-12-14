import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReplayDetailResult, ReplaySessionRow } from "../core";
import {
  buildStageFilterOptions,
  formatDuration,
  formatRelativeAge,
  stageBadgeTone,
} from "./helpers";
import {
  ClickIcon,
  ClockIcon,
  ExternalLinkIcon,
  FlameIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SmartphoneIcon,
  TabletIcon,
  TrashIcon,
} from "./icons";
import { useReplayAdminContext } from "./InternalAdminShell";

const WATCHED_KEY = "rk_internal_watched_replays_v1";

export interface ReplayDashboardProps {
  apiBasePath?: string;
  heatmapsHref?: string;
  trackedPaths?: readonly string[];
  funnelStages?: readonly string[];
  initialSessionId?: string | null;
  accentColor?: string;
}

export function ReplayDashboard(props: ReplayDashboardProps) {
  const ctx = useReplayAdminContext();
  const apiBasePath = (props.apiBasePath ?? ctx.apiBasePath).replace(/\/+$/, "");
  const heatmapsHref = props.heatmapsHref ?? ctx.heatmapsHref;
  const trackedPaths = props.trackedPaths ?? ctx.trackedPaths;
  const funnelStages = props.funnelStages ?? ctx.funnelStages;
  const accentColor = props.accentColor ?? "#5B34E6";

  const [pathFilter, setPathFilter] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [deviceFilter, setDeviceFilter] = useState<string>("");
  const [platformFilter, setPlatformFilter] = useState<string>("");
  const [days, setDays] = useState<number>(7);
  const [sort, setSort] = useState<string>("newest");
  const [rageOnly, setRageOnly] = useState(false);
  const [hasReplayOnly, setHasReplayOnly] = useState(false);

  const [sessions, setSessions] = useState<ReplaySessionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(() => {
    if (props.initialSessionId) return props.initialSessionId;
    if (typeof window !== "undefined") {
      return new URLSearchParams(window.location.search).get("session");
    }
    return null;
  });

  const [watched, setWatched] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const parsed: unknown = JSON.parse(
        window.localStorage.getItem(WATCHED_KEY) || "[]"
      );
      return Array.isArray(parsed)
        ? new Set(parsed.filter((v): v is string => typeof v === "string"))
        : new Set();
    } catch {
      return new Set();
    }
  });

  const [detail, setDetail] = useState<ReplayDetailResult | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(2);
  const [skipInactive, setSkipInactive] = useState(true);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [totalTimeMs, setTotalTimeMs] = useState(0);
  const [activeUrl, setActiveUrl] = useState<string>("");

  const mountedRef = useRef(true);
  const stageWrapRef = useRef<HTMLDivElement | null>(null);
  const playerMountRef = useRef<HTMLDivElement | null>(null);
  const replayerRef = useRef<any>(null);
  const listAbortRef = useRef<AbortController | null>(null);
  const listReqIdRef = useRef(0);
  const detailReqIdRef = useRef(0);

  const playingRef = useRef(playing);
  playingRef.current = playing;
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const skipInactiveRef = useRef(skipInactive);
  skipInactiveRef.current = skipInactive;
  const currentTimeMsRef = useRef(currentTimeMs);
  currentTimeMsRef.current = currentTimeMs;
  const totalTimeMsRef = useRef(totalTimeMs);
  totalTimeMsRef.current = totalTimeMs;
  const getAuthHeadersRef = useRef(ctx.getAuthHeaders);
  getAuthHeadersRef.current = ctx.getAuthHeaders;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      listAbortRef.current?.abort();
    };
  }, []);

  const stageOptions = useMemo(
    () => buildStageFilterOptions(funnelStages),
    [funnelStages]
  );

  const loadList = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    listAbortRef.current = controller;
    const reqId = ++listReqIdRef.current;

    setListLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeadersRef.current();
      if (!mountedRef.current || reqId !== listReqIdRef.current) return;
      const qs = new URLSearchParams({
        days: String(days),
        stage: stageFilter,
        sort,
        limit: "50",
      });
      if (pathFilter) qs.set("path", pathFilter);
      if (deviceFilter) qs.set("deviceType", deviceFilter);
      if (platformFilter) qs.set("platform", platformFilter);
      if (rageOnly) qs.set("rageOnly", "true");
      if (hasReplayOnly) qs.set("hasReplayOnly", "true");

      const res = await fetch(`${apiBasePath}/replays?${qs.toString()}`, {
        headers,
        credentials: "same-origin",
        signal: controller?.signal,
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (!mountedRef.current || reqId !== listReqIdRef.current) return;
      const rows = Array.isArray(data.sessions) ? data.sessions : [];
      setSessions(rows);
      setTotal(typeof data.total === "number" ? data.total : rows.length);
      if (rows.length > 0) {
        setSelectedId((prev) => prev ?? rows[0].sessionId);
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (!mountedRef.current || reqId !== listReqIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load replays");
    } finally {
      if (mountedRef.current && reqId === listReqIdRef.current) {
        setListLoading(false);
      }
    }
  }, [
    apiBasePath,
    ctx.getAuthHeaders,
    days,
    deviceFilter,
    hasReplayOnly,
    pathFilter,
    platformFilter,
    rageOnly,
    sort,
    stageFilter,
  ]);

  useEffect(() => {
    void loadList();
    return () => {
      listAbortRef.current?.abort();
    };
  }, [loadList]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailLoading(false);
      return;
    }
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const reqId = ++detailReqIdRef.current;
    let cancelled = false;
    setDetailLoading(true);
    setPlaying(false);
    setCurrentTimeMs(0);

    (async () => {
      try {
        const headers = await getAuthHeadersRef.current();
        if (cancelled || reqId !== detailReqIdRef.current) return;
        const res = await fetch(
          `${apiBasePath}/replays/${encodeURIComponent(selectedId)}`,
          {
            headers,
            credentials: "same-origin",
            signal: controller?.signal,
          }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as ReplayDetailResult;
        if (cancelled || !mountedRef.current || reqId !== detailReqIdRef.current) {
          return;
        }
        setDetail(data);
        setActiveUrl(data.session.path);

        setWatched((prev) => {
          const next = new Set(prev);
          next.add(selectedId);
          try {
            window.localStorage.setItem(
              WATCHED_KEY,
              JSON.stringify([...next].slice(-250))
            );
          } catch {
            // ignore
          }
          return next;
        });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!cancelled && mountedRef.current && reqId === detailReqIdRef.current) {
          setError(
            err instanceof Error ? err.message : "Failed to load replay"
          );
        }
      } finally {
        if (!cancelled && mountedRef.current && reqId === detailReqIdRef.current) {
          setDetailLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      controller?.abort();
    };
  }, [apiBasePath, ctx.getAuthHeaders, selectedId]);

  useEffect(() => {
    const mount = playerMountRef.current;
    if (!mount) return;
    mount.innerHTML = "";
    if (replayerRef.current) {
      try {
        replayerRef.current.pause?.();
        replayerRef.current.destroy?.();
      } catch {
        // ignore
      }
      replayerRef.current = null;
    }

    if (!detail || !detail.events || detail.events.length < 2) {
      setTotalTimeMs(detail?.session.durationMs || 0);
      return;
    }

    let cancelled = false;
    let tickTimer: number | undefined;
    let resizeObs: ResizeObserver | null = null;
    let lastReportedMs = -1;

    void import("rrweb")
      .then(({ Replayer }) => {
        if (cancelled || !mountedRef.current || !playerMountRef.current) return;
        const replayer = new Replayer(detail.events as any, {
          root: playerMountRef.current,
          speed: speedRef.current,
          skipInactive: skipInactiveRef.current,
          showWarning: false,
          mouseTail: { strokeStyle: accentColor, lineWidth: 2 },
        });
        replayerRef.current = replayer;

        const meta = replayer.getMetaData();
        setTotalTimeMs(meta.totalTime || detail.session.durationMs || 1000);

        const fitScale = () => {
          const stage = stageWrapRef.current;
          const wrapper = playerMountRef.current?.querySelector(
            ".replayer-wrapper"
          ) as HTMLElement | null;
          if (!stage || !wrapper) return;
          const vw = detail.session.viewportW || 1280;
          const vh = detail.session.viewportH || 800;
          const availW = Math.max(80, stage.clientWidth - 32);
          const availH = Math.max(80, stage.clientHeight - 32);
          const scale = Math.max(0.1, Math.min(availW / vw, availH / vh, 1));
          wrapper.style.transform = `scale(${scale})`;
          wrapper.style.transformOrigin = "top left";
          wrapper.style.width = `${vw}px`;
          wrapper.style.height = `${vh}px`;
          if (playerMountRef.current) {
            playerMountRef.current.style.width = `${Math.round(vw * scale)}px`;
            playerMountRef.current.style.height = `${Math.round(vh * scale)}px`;
          }
        };
        fitScale();
        if (typeof ResizeObserver !== "undefined" && stageWrapRef.current) {
          resizeObs = new ResizeObserver(fitScale);
          resizeObs.observe(stageWrapRef.current);
        }

        replayer.on("finish", () => {
          if (!cancelled && mountedRef.current) setPlaying(false);
        });
        replayer.on("event-cast", (ev: any) => {
          if (
            !cancelled &&
            mountedRef.current &&
            ev?.type === 4 &&
            typeof ev?.data?.href === "string"
          ) {
            setActiveUrl(ev.data.href);
          }
        });

        replayer.play(0);
        setPlaying(true);

        tickTimer = window.setInterval(() => {
          if (cancelled || !replayerRef.current || !playingRef.current) return;
          const t = replayerRef.current.getCurrentTime();
          if (typeof t === "number" && Number.isFinite(t) && t !== lastReportedMs) {
            lastReportedMs = t;
            setCurrentTimeMs(t);
          }
        }, 200);
      })
      .catch((err) => {
        if (!cancelled && mountedRef.current) {
          setError(
            err instanceof Error
              ? `Player error: ${err.message}`
              : "Failed to initialize replay player"
          );
        }
      });

    return () => {
      cancelled = true;
      if (tickTimer !== undefined) window.clearInterval(tickTimer);
      resizeObs?.disconnect();
      if (replayerRef.current) {
        try {
          replayerRef.current.pause?.();
          replayerRef.current.destroy?.();
        } catch {
          // ignore
        }
        replayerRef.current = null;
      }
      if (playerMountRef.current) {
        playerMountRef.current.innerHTML = "";
      }
    };
  }, [accentColor, detail]);

  useEffect(() => {
    replayerRef.current?.setConfig({ speed, skipInactive });
  }, [speed, skipInactive]);

  const togglePlay = useCallback(() => {
    const r = replayerRef.current;
    if (!r) return;
    if (playingRef.current) {
      r.pause();
      setPlaying(false);
    } else {
      const cur = currentTimeMsRef.current;
      const tot = totalTimeMsRef.current;
      r.play(cur >= tot - 200 ? 0 : cur);
      setPlaying(true);
    }
  }, []);

  const seekTo = useCallback((ms: number) => {
    const r = replayerRef.current;
    const clamped = Math.max(0, Math.min(totalTimeMsRef.current, ms));
    setCurrentTimeMs(clamped);
    if (!r) return;
    if (playingRef.current) r.play(clamped);
    else r.pause(clamped);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        seekTo(currentTimeMsRef.current + 5000);
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        seekTo(currentTimeMsRef.current - 5000);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [seekTo, togglePlay]);

  const handleDelete = async (sessionId: string) => {
    if (
      !window.confirm("Permanently delete this session replay and its events?")
    ) {
      return;
    }
    try {
      const headers = await getAuthHeadersRef.current();
      const res = await fetch(
        `${apiBasePath}/replays/${encodeURIComponent(sessionId)}`,
        {
          method: "DELETE",
          headers,
          credentials: "same-origin",
        }
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `Delete failed (HTTP ${res.status})`);
      }
      if (!mountedRef.current) return;
      setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
      setTotal((prev) => Math.max(0, prev - 1));
      setSelectedId((prev) => {
        if (prev === sessionId) {
          setDetail(null);
          return null;
        }
        return prev;
      });
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Failed to delete replay");
      }
    }
  };

  const markerPins = useMemo(() => {
    if (!detail || totalTimeMs <= 0) return [];
    const startMs = new Date(detail.session.startedAt).getTime();
    return detail.markers
      .map((m) => {
        const offsetMs = Math.max(
          0,
          new Date(m.createdAt).getTime() - startMs
        );
        return {
          ...m,
          offsetMs,
          pct: Math.min(100, (offsetMs / totalTimeMs) * 100),
        };
      })
      .filter((m) => m.kind !== "scroll");
  }, [detail, totalTimeMs]);

  return (
    <div className="rk-workspace">
      <div className="rk-toolbar">
        <select
          value={pathFilter}
          onChange={(e) => setPathFilter(e.target.value)}
          className="rk-select"
        >
          <option value="">All entry paths</option>
          {trackedPaths.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        <select
          value={stageFilter}
          onChange={(e) => setStageFilter(e.target.value)}
          className="rk-select"
        >
          {stageOptions.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        <select
          value={deviceFilter}
          onChange={(e) => setDeviceFilter(e.target.value)}
          className="rk-select"
        >
          <option value="">All devices</option>
          <option value="mobile">Mobile</option>
          <option value="tablet">Tablet</option>
          <option value="desktop">Desktop</option>
        </select>

        <select
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value)}
          className="rk-select"
        >
          <option value="">All platforms</option>
          <option value="web">Web</option>
          <option value="ios">iOS</option>
          <option value="android">Android</option>
        </select>

        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="rk-select"
        >
          <option value={1}>Last 24h</option>
          <option value={7}>Last 7d</option>
          <option value={14}>Last 14d</option>
          <option value={30}>Last 30d</option>
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="rk-select"
        >
          <option value="newest">Newest</option>
          <option value="longest">Longest</option>
          <option value="most_rage">Most rage clicks</option>
          <option value="most_clicks">Most clicks</option>
          <option value="deepest_scroll">Deepest scroll</option>
        </select>

        <label className="rk-check">
          <input
            type="checkbox"
            checked={rageOnly}
            onChange={(e) => setRageOnly(e.target.checked)}
          />
          Rage only
        </label>

        <label className="rk-check">
          <input
            type="checkbox"
            checked={hasReplayOnly}
            onChange={(e) => setHasReplayOnly(e.target.checked)}
          />
          Has video replay
        </label>

        <div className="rk-toolbar-right">
          <span style={{ color: "#94A3B8" }}>{total} sessions</span>
          <button
            type="button"
            className="rk-btn"
            onClick={() => void loadList()}
          >
            <RefreshIcon size={13} />
            Refresh
          </button>
        </div>
      </div>

      {error ? <div className="rk-error">{error}</div> : null}

      <div className="rk-grid-3">
        <aside className="rk-pane-left">
          {listLoading ? (
            <div style={{ padding: 20, fontSize: 12, color: "#94A3B8" }}>
              Loading recordings…
            </div>
          ) : sessions.length === 0 ? (
            <div style={{ padding: 20, fontSize: 12, color: "#94A3B8" }}>
              No sessions match these filters yet.
            </div>
          ) : (
            <ul className="rk-list">
              {sessions.map((s) => {
                const active = s.sessionId === selectedId;
                const seen = watched.has(s.sessionId);
                return (
                  <li key={s.sessionId} className="rk-list-item">
                    <button
                      type="button"
                      onClick={() => setSelectedId(s.sessionId)}
                      className={`rk-session-btn${active ? " rk-active" : ""}`}
                    >
                      <div className="rk-row-between">
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          {s.deviceType === "mobile" ? (
                            <SmartphoneIcon size={13} />
                          ) : s.deviceType === "tablet" ? (
                            <TabletIcon size={13} />
                          ) : (
                            <MonitorIcon size={13} />
                          )}
                          <span
                            className="rk-truncate"
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: seen ? "#94A3B8" : "#fff",
                            }}
                          >
                            {s.path}
                          </span>
                          {s.platform !== "web" ? (
                            <span className="rk-badge rk-badge-sky">
                              {s.platform}
                            </span>
                          ) : null}
                          {s.country ? (
                            <span className="rk-badge rk-badge-slate">
                              {s.country}
                            </span>
                          ) : null}
                        </div>
                        <span
                          style={{
                            fontSize: 11,
                            color: "#64748B",
                            flexShrink: 0,
                          }}
                        >
                          {formatRelativeAge(s.startedAt)}
                        </span>
                      </div>

                      <div className="rk-meta-row">
                        <span
                          className={`rk-badge ${stageBadgeTone(s.furthestStage)}`}
                        >
                          {s.furthestStage}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: "#94A3B8",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          <ClockIcon size={11} />
                          {formatDuration(s.durationMs)}
                        </span>
                        <span
                          style={{
                            fontSize: 11,
                            color: "#94A3B8",
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                          }}
                        >
                          <ClickIcon size={11} />
                          {s.clickCount}
                        </span>
                        {s.rageClickCount > 0 ? (
                          <span className="rk-badge rk-badge-red">
                            <FlameIcon size={11} />
                            {s.rageClickCount}
                          </span>
                        ) : null}
                        {!s.hasReplay ? (
                          <span
                            style={{
                              fontSize: 10,
                              color: "#64748B",
                              marginLeft: "auto",
                            }}
                          >
                            metrics only
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="rk-stage-col">
          <div className="rk-chrome-bar">
            <div className="rk-mono rk-truncate" style={{ color: "#CBD5E1" }}>
              {activeUrl || detail?.session.path || "Select a recording"}
            </div>
            {detail ? (
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <a
                  href={`${heatmapsHref}?path=${encodeURIComponent(detail.session.path)}`}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    color: "#94A3B8",
                    textDecoration: "none",
                  }}
                >
                  Heatmap <ExternalLinkIcon size={12} />
                </a>
                <button
                  type="button"
                  onClick={() => void handleDelete(detail.session.sessionId)}
                  className="rk-btn rk-btn-danger"
                  title="Delete replay"
                >
                  <TrashIcon size={14} />
                </button>
              </div>
            ) : null}
          </div>

          <div ref={stageWrapRef} className="rk-stage-wrap">
            {detailLoading ? (
              <div style={{ fontSize: 12, color: "#94A3B8" }}>
                Loading recording chunks…
              </div>
            ) : !detail ? (
              <div style={{ fontSize: 12, color: "#64748B" }}>
                Pick a session from the left playlist to replay.
              </div>
            ) : !detail.session.hasReplay || detail.events.length < 2 ? (
              <div
                style={{
                  maxWidth: 360,
                  textAlign: "center",
                  fontSize: 12,
                  color: "#94A3B8",
                  lineHeight: 1.5,
                }}
              >
                <div style={{ color: "#E2E8F0", fontWeight: 600, marginBottom: 6 }}>
                  Metrics &amp; event timeline only
                </div>
                <div>
                  Inspect clicks, taps, scroll depth, and funnel milestones in
                  the right panel.
                </div>
              </div>
            ) : null}
            <div
              ref={playerMountRef}
              className="rk-player-frame"
              style={{
                display:
                  detail && detail.events.length >= 2 ? "block" : "none",
              }}
            />
          </div>

          <div className="rk-transport">
            <div
              className="rk-scrubber"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0 || totalTimeMs <= 0) return;
                const ratio = Math.max(
                  0,
                  Math.min(1, (e.clientX - rect.left) / rect.width)
                );
                seekTo(ratio * totalTimeMs);
              }}
            >
              <div className="rk-scrubber-track">
                <div
                  className="rk-scrubber-fill"
                  style={{
                    width: `${
                      totalTimeMs > 0
                        ? Math.min(100, (currentTimeMs / totalTimeMs) * 100)
                        : 0
                    }%`,
                  }}
                />
              </div>
              {markerPins.map((pin) => (
                <div
                  key={pin.id}
                  title={`${pin.kind}: ${pin.targetKey || pin.sectionKey || ""}`}
                  className={`rk-pin ${
                    pin.kind === "rage_click" || pin.kind === "rage_tap"
                      ? "rk-pin-rage"
                      : pin.kind === "milestone"
                        ? "rk-pin-milestone"
                        : pin.kind === "navigation" || pin.kind === "screen_view"
                          ? "rk-pin-nav"
                          : "rk-pin-click"
                  }`}
                  style={{ left: `${pin.pct}%` }}
                />
              ))}
            </div>

            <div className="rk-transport-row">
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  type="button"
                  onClick={togglePlay}
                  disabled={!detail || detail.events.length < 2}
                  className="rk-btn rk-btn-primary"
                >
                  {playing ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                  {playing ? "Pause" : "Play"}
                </button>
                <span className="rk-mono" style={{ color: "#CBD5E1" }}>
                  {formatDuration(currentTimeMs)} / {formatDuration(totalTimeMs)}
                </span>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                <label className="rk-check">
                  <input
                    type="checkbox"
                    checked={skipInactive}
                    onChange={(e) => setSkipInactive(e.target.checked)}
                  />
                  Skip inactivity
                </label>
                <div className="rk-segmented">
                  {[1, 2, 4, 8].map((sp) => (
                    <button
                      key={sp}
                      type="button"
                      onClick={() => setSpeed(sp)}
                      className={speed === sp ? "rk-active" : ""}
                    >
                      {sp}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        <aside className="rk-pane-right">
          {detail ? (
            <>
              <div className="rk-card">
                <div style={{ fontWeight: 600, color: "#fff" }}>
                  Session Details
                </div>
                <div className="rk-kv-grid">
                  <span className="rk-kv-k">Entry:</span>
                  <span className="rk-kv-v">{detail.session.path}</span>
                  <span className="rk-kv-k">Last path:</span>
                  <span className="rk-kv-v">
                    {detail.session.lastPath || "-"}
                  </span>
                  <span className="rk-kv-k">Stage:</span>
                  <span className="rk-kv-v">{detail.session.furthestStage}</span>
                  <span className="rk-kv-k">Platform:</span>
                  <span className="rk-kv-v">
                    {detail.session.platform} ({detail.session.deviceType})
                  </span>
                  <span className="rk-kv-k">Viewport:</span>
                  <span className="rk-kv-v">
                    {detail.session.viewportW}×{detail.session.viewportH}
                  </span>
                  <span className="rk-kv-k">Locale / Geo:</span>
                  <span className="rk-kv-v">
                    {detail.session.locale || "en"} /{" "}
                    {detail.session.country || "-"}
                  </span>
                  <span className="rk-kv-k">Scroll:</span>
                  <span className="rk-kv-v">{detail.session.maxScrollPct}%</span>
                  <span className="rk-kv-k">UTM:</span>
                  <span className="rk-kv-v">
                    {detail.session.utmCampaign ||
                      detail.session.utmSource ||
                      "-"}
                  </span>
                  <span className="rk-kv-k">In-App:</span>
                  <span className="rk-kv-v">
                    {detail.session.inAppBrowser || "Browser"}
                  </span>
                </div>
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>
                  Event Timeline ({markerPins.length})
                </div>
                {markerPins.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#64748B" }}>
                    No discrete markers recorded yet.
                  </div>
                ) : (
                  <ul
                    className="rk-list"
                    style={{ display: "flex", flexDirection: "column", gap: 6 }}
                  >
                    {markerPins.map((m) => (
                      <li key={m.id}>
                        <button
                          type="button"
                          onClick={() => seekTo(m.offsetMs)}
                          className="rk-timeline-btn"
                        >
                          <div className="rk-row-between">
                            <span
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color:
                                  m.kind === "rage_click" ||
                                  m.kind === "rage_tap"
                                    ? "#F87171"
                                    : m.kind === "dead_click"
                                      ? "#FBBF24"
                                      : m.kind === "milestone"
                                        ? "#34D399"
                                        : m.kind === "navigation" ||
                                            m.kind === "screen_view"
                                          ? "#38BDF8"
                                          : "#E2E8F0",
                              }}
                            >
                              {m.kind}
                            </span>
                            <span
                              className="rk-mono"
                              style={{ fontSize: 10, color: "#64748B" }}
                            >
                              {formatDuration(m.offsetMs)}
                            </span>
                          </div>
                          <div
                            className="rk-truncate"
                            style={{
                              marginTop: 3,
                              fontSize: 11,
                              color: "#94A3B8",
                            }}
                          >
                            {m.targetKey || m.sectionKey || "-"}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : (
            <div style={{ fontSize: 12, color: "#64748B" }}>
              Select a session to inspect events.
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
