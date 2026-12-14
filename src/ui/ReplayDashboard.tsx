import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReplayDetailResult, ReplaySessionRow } from "../core";
import {
  buildStageFilterOptions,
  eventLabel,
  eventLane,
  formatDuration,
  formatRelativeAge,
  humanizeKey,
  prettyTarget,
  rulerMarks,
  type EventLane,
} from "./helpers";
import {
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SmartphoneIcon,
  TabletIcon,
} from "./icons";
import { useReplayAdminContext } from "./InternalAdminShell";

const WATCHED_KEY = "rk_internal_watched_replays_v1";

export interface ReplayDashboardProps {
  apiBasePath?: string;
  heatmapsHref?: string;
  trackedPaths?: readonly string[];
  funnelStages?: readonly string[];
  initialSessionId?: string | null;
  /** Colour of the replayed pointer trail. Defaults to the shell's accent. */
  accentColor?: string;
}

const TAPE_LANES: ReadonlyArray<{ lane: EventLane; label: string }> = [
  { lane: "click", label: "Clicks" },
  { lane: "rage", label: "Rage clicks" },
  { lane: "dead", label: "Dead clicks" },
  { lane: "page", label: "Pages, sections" },
  { lane: "step", label: "Funnel steps" },
];

const TICK_CLASS: Record<EventLane, string> = {
  click: "rk-tick",
  rage: "rk-tick rk-tick-rage",
  dead: "rk-tick rk-tick-dead",
  page: "rk-tick rk-tick-page",
  step: "rk-tick rk-tick-step",
};

export function ReplayDashboard(props: ReplayDashboardProps) {
  const ctx = useReplayAdminContext();
  const apiBasePath = (props.apiBasePath ?? ctx.apiBasePath).replace(/\/+$/, "");
  const heatmapsHref = props.heatmapsHref ?? ctx.heatmapsHref;
  const trackedPaths = props.trackedPaths ?? ctx.trackedPaths;
  const funnelStages = props.funnelStages ?? ctx.funnelStages;
  const accentColor = props.accentColor;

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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const logPaneRef = useRef<HTMLElement | null>(null);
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
        let trailColor = accentColor;
        if (!trailColor && rootRef.current) {
          trailColor = window
            .getComputedStyle(rootRef.current)
            .getPropertyValue("--rk-accent")
            .trim();
        }
        const replayer = new Replayer(detail.events as any, {
          root: playerMountRef.current,
          speed: speedRef.current,
          skipInactive: skipInactiveRef.current,
          showWarning: false,
          // Blocked elements arrive as empty boxes; shade them so they read as hidden, not broken.
          insertStyleRules: [
            "[data-replay-block], .rr-block { background: #E6EAEE !important; outline: 1px dashed #77818B; outline-offset: -1px; }",
          ],
          mouseTail: { strokeStyle: trailColor || "#14181C", lineWidth: 2 },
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

  // Where the recording's first frame sits on the visit's clock (0 for old recordings).
  const clockShiftMs = useMemo(() => {
    const evs = detail?.events as
      | Array<{ type?: number; timestamp?: number; data?: any }>
      | undefined;
    if (!evs || evs.length === 0) return 0;
    const first = evs[0]?.timestamp;
    const sync = evs.find((e) => e?.type === 5 && e?.data?.tag === "rk-clock");
    const tMs = sync?.data?.payload?.tMs;
    if (
      typeof first !== "number" ||
      typeof tMs !== "number" ||
      typeof sync?.timestamp !== "number"
    ) {
      return 0;
    }
    return tMs - (sync.timestamp - first);
  }, [detail]);

  const markerPins = useMemo(() => {
    if (!detail || totalTimeMs <= 0) return [];
    const startMs =
      new Date(detail.session.startedAt).getTime() + clockShiftMs;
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
  }, [clockShiftMs, detail, totalTimeMs]);

  const currentMarkerId = useMemo(() => {
    let found: string | number | null = null;
    for (const m of markerPins) {
      if (m.offsetMs <= currentTimeMs + 150) found = m.id;
      else break;
    }
    return found;
  }, [currentTimeMs, markerPins]);

  // Keep the current event in view in the log, without moving the page itself.
  useEffect(() => {
    const pane = logPaneRef.current;
    if (!pane || currentMarkerId === null) return;
    if (pane.scrollHeight <= pane.clientHeight + 1) return;
    const row = pane.querySelector<HTMLElement>("tr.rk-current");
    if (!row) return;
    const paneBox = pane.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    const top = rowBox.top - paneBox.top + pane.scrollTop;
    const bottom = top + rowBox.height;
    if (top < pane.scrollTop + 8) pane.scrollTop = Math.max(0, top - 8);
    else if (bottom > pane.scrollTop + pane.clientHeight - 40) {
      // Leave a row of context below the current event.
      pane.scrollTop = bottom - pane.clientHeight + 40;
    }
  }, [currentMarkerId]);

  const marks = useMemo(() => rulerMarks(totalTimeMs), [totalTimeMs]);
  const playedPct =
    totalTimeMs > 0 ? Math.min(100, (currentTimeMs / totalTimeMs) * 100) : 0;
  const hasRecording = Boolean(detail && detail.events.length >= 2);
  const session = detail?.session ?? null;

  const seekFromPointer = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || totalTimeMs <= 0) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seekTo(ratio * totalTimeMs);
  };

  return (
    <div className="rk-workspace" ref={rootRef}>
      <div className="rk-toolbar">
        <select
          value={pathFilter}
          onChange={(e) => setPathFilter(e.target.value)}
          className="rk-select"
          aria-label="Entry page"
        >
          <option value="">Any page</option>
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
          aria-label="Funnel stage"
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
          aria-label="Device"
        >
          <option value="">Any device</option>
          <option value="mobile">Phone</option>
          <option value="tablet">Tablet</option>
          <option value="desktop">Desktop</option>
        </select>

        <select
          value={platformFilter}
          onChange={(e) => setPlatformFilter(e.target.value)}
          className="rk-select"
          aria-label="Platform"
        >
          <option value="">Any platform</option>
          <option value="web">Web</option>
          <option value="ios">iOS</option>
          <option value="android">Android</option>
        </select>

        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="rk-select"
          aria-label="Period"
        >
          <option value={1}>Last 24 hours</option>
          <option value={7}>Last 7 days</option>
          <option value={14}>Last 14 days</option>
          <option value={30}>Last 30 days</option>
        </select>

        <select
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          className="rk-select"
          aria-label="Sort"
        >
          <option value="newest">Newest first</option>
          <option value="longest">Longest first</option>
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
          Rage clicks only
        </label>

        <label className="rk-check">
          <input
            type="checkbox"
            checked={hasReplayOnly}
            onChange={(e) => setHasReplayOnly(e.target.checked)}
          />
          With a recording
        </label>

        <div className="rk-toolbar-right">
          <span>
            {total} {total === 1 ? "session" : "sessions"}
          </span>
          <button type="button" className="rk-btn" onClick={() => void loadList()}>
            <RefreshIcon size={13} />
            Refresh
          </button>
        </div>
      </div>

      {error ? (
        <div className="rk-error" role="alert">
          Could not load: {error}. Check the API route and press Refresh.
        </div>
      ) : null}

      <div className="rk-grid-replay">
        <aside className="rk-pane-list" aria-label="Sessions">
          {listLoading ? (
            <div className="rk-empty">Loading sessions…</div>
          ) : sessions.length === 0 ? (
            <div className="rk-empty">
              <strong>No sessions match these filters.</strong>
              Widen the period or clear a filter. New visits appear here within
              a few seconds of the page closing.
            </div>
          ) : (
            <>
              <div className="rk-srow-head" aria-hidden="true">
                <span>Started</span>
                <span>Entry</span>
                <span className="rk-num">Length</span>
                <span className="rk-num">Clicks</span>
                <span>Got to</span>
              </div>
              {sessions.map((s) => {
                const active = s.sessionId === selectedId;
                const seen = watched.has(s.sessionId);
                const stageIndex = funnelStages.indexOf(s.furthestStage);
                const sub = [
                  s.platform !== "web" ? s.platform : "",
                  s.country || "",
                  s.hasReplay ? "" : "no recording",
                ]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <button
                    key={s.sessionId}
                    type="button"
                    onClick={() => setSelectedId(s.sessionId)}
                    aria-pressed={active}
                    className={`rk-srow${active ? " rk-active" : ""}`}
                  >
                    <span className="rk-srow-when">
                      {s.deviceType === "mobile" ? (
                        <SmartphoneIcon size={14} />
                      ) : s.deviceType === "tablet" ? (
                        <TabletIcon size={14} />
                      ) : (
                        <MonitorIcon size={14} />
                      )}
                      {formatRelativeAge(s.startedAt)}
                    </span>
                    <span className="rk-srow-path">
                      <span
                        className="rk-truncate"
                        style={{ fontWeight: seen ? 400 : 600 }}
                        title={s.path}
                      >
                        {s.path}
                      </span>
                      {sub ? <span className="rk-srow-sub rk-truncate">{sub}</span> : null}
                    </span>
                    <span className="rk-num">{formatDuration(s.durationMs)}</span>
                    <span className="rk-num">
                      {s.clickCount}
                      {s.rageClickCount > 0 ? (
                        <span className="rk-rage" title="Rage clicks">
                          {" "}
                          +{s.rageClickCount}
                        </span>
                      ) : null}
                    </span>
                    <span className="rk-stage-cell">
                      <span className="rk-truncate">
                        {humanizeKey(s.furthestStage)}
                      </span>
                      {stageIndex >= 0 ? (
                        <span className="rk-meter" aria-hidden="true">
                          {funnelStages.map((st, i) => (
                            <i key={st} className={i <= stageIndex ? "rk-on" : ""} />
                          ))}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </aside>

        <section className="rk-deck" aria-label="Replay">
          <div className="rk-deck-bar">
            <div className="rk-truncate" title={activeUrl || session?.path || ""}>
              {activeUrl || session?.path || "No session selected"}
            </div>
            {session ? (
              <div className="rk-deck-actions">
                <a
                  className="rk-link"
                  href={`${heatmapsHref}?path=${encodeURIComponent(session.path)}`}
                >
                  Heatmap of this page
                </a>
                <button
                  type="button"
                  onClick={() => void handleDelete(session.sessionId)}
                  className="rk-btn rk-btn-quiet"
                >
                  Delete
                </button>
              </div>
            ) : null}
          </div>

          <div ref={stageWrapRef} className="rk-stage-wrap">
            {detailLoading ? (
              <div className="rk-note">Loading the recording…</div>
            ) : !detail ? (
              <div className="rk-empty">
                <strong>Pick a session.</strong>
                Choose a row on the left to watch what that visitor did.
              </div>
            ) : !hasRecording ? (
              <div className="rk-empty">
                <strong>This session has no recording.</strong>
                It was outside the recording sample. The tape and the event log
                below still show every click and step.
              </div>
            ) : null}
            <div
              ref={playerMountRef}
              className="rk-player-frame"
              style={{ display: hasRecording ? "block" : "none" }}
            />
          </div>

          <div className="rk-transport">
            <div className="rk-transport-left">
              <button
                type="button"
                onClick={togglePlay}
                disabled={!hasRecording}
                className="rk-btn rk-btn-primary"
              >
                {playing ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
                {playing ? "Pause" : "Play"}
              </button>
              <div className="rk-timecode" aria-label="Position">
                {formatDuration(currentTimeMs)}
                <span> / {formatDuration(totalTimeMs)}</span>
              </div>
            </div>
            <div className="rk-transport-right">
              <label className="rk-check">
                <input
                  type="checkbox"
                  checked={skipInactive}
                  onChange={(e) => setSkipInactive(e.target.checked)}
                />
                Skip idle time
              </label>
              <div className="rk-segmented" role="group" aria-label="Playback speed">
                {[1, 2, 4, 8].map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => setSpeed(sp)}
                    aria-pressed={speed === sp}
                    className={speed === sp ? "rk-active" : ""}
                  >
                    {sp}×
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="rk-tape">
            <div className="rk-tape-grid">
              <div className="rk-tape-labels" aria-hidden="true">
                {TAPE_LANES.map((l) => (
                  <div key={l.lane} className="rk-tape-label">
                    {l.label}
                  </div>
                ))}
              </div>
              <div
                className="rk-tape-track"
                onClick={seekFromPointer}
                title="Click to jump to that moment"
              >
                <div className="rk-tape-played" style={{ width: `${playedPct}%` }} />
                <div className="rk-tape-ruler" aria-hidden="true">
                  {marks.map((t) => (
                    <span
                      key={t}
                      style={{
                        left: `${totalTimeMs > 0 ? (t / totalTimeMs) * 100 : 0}%`,
                      }}
                    >
                      {formatDuration(t)}
                    </span>
                  ))}
                </div>
                {TAPE_LANES.map((l) => (
                  <div key={l.lane} className="rk-tape-lane">
                    {markerPins
                      .filter((m) => eventLane(m.kind) === l.lane)
                      .map((m) => (
                        <i
                          key={m.id}
                          className={TICK_CLASS[l.lane]}
                          style={{ left: `${m.pct}%` }}
                        />
                      ))}
                  </div>
                ))}
                <div className="rk-playhead" style={{ left: `${playedPct}%` }} />
              </div>
            </div>
          </div>

        </section>

        <aside className="rk-pane-log" aria-label="Events in this session" ref={logPaneRef}>
          {session ? (
            <>
              <dl className="rk-facts">
                <div>
                  <dt>Device</dt>
                  <dd>
                    {session.deviceType}, {session.viewportW}×{session.viewportH}
                  </dd>
                </div>
                <div>
                  <dt>Platform</dt>
                  <dd>{session.inAppBrowser || session.platform}</dd>
                </div>
                <div>
                  <dt>Locale</dt>
                  <dd>
                    {session.locale || "en"}
                    {session.country ? `, ${session.country}` : ""}
                  </dd>
                </div>
                <div>
                  <dt>Scrolled</dt>
                  <dd>{session.maxScrollPct}%</dd>
                </div>
                <div>
                  <dt>Got to</dt>
                  <dd>{humanizeKey(session.furthestStage)}</dd>
                </div>
                {session.utmCampaign || session.utmSource ? (
                  <div>
                    <dt>Campaign</dt>
                    <dd>{session.utmCampaign || session.utmSource}</dd>
                  </div>
                ) : null}
                {session.lastPath &&
                session.lastPath.split("?")[0] !== session.path.split("?")[0] ? (
                  <div>
                    <dt>Left from</dt>
                    <dd title={session.lastPath}>{session.lastPath}</dd>
                  </div>
                ) : null}
              </dl>

              {markerPins.length === 0 ? (
                <div className="rk-empty">No clicks or steps were recorded in this session.</div>
              ) : (
                <table className="rk-table rk-log">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Event</th>
                      <th>Where</th>
                    </tr>
                  </thead>
                  <tbody>
                    {markerPins.map((m) => {
                      const lane = eventLane(m.kind);
                      const isPage =
                        m.kind === "navigation" || m.kind === "screen_view";
                      const where = isPage
                        ? {
                            text: (m.targetKey || "-").split("?")[0] || "-",
                            isSelector: false,
                          }
                        : m.targetKey
                          ? prettyTarget(m.targetKey)
                          : { text: m.sectionKey || "-", isSelector: false };
                      return (
                        <tr
                          key={m.id}
                          className={m.id === currentMarkerId ? "rk-current" : ""}
                          onClick={() => seekTo(m.offsetMs)}
                        >
                          <td>{formatDuration(m.offsetMs)}</td>
                          <td
                            className={
                              lane === "rage" ? "rk-rage" : lane === "dead" ? "rk-dead" : ""
                            }
                          >
                            {eventLabel(m.kind)}
                          </td>
                          <td
                            className={where.isSelector ? "rk-wrap rk-code" : "rk-wrap"}
                            title={m.targetKey || undefined}
                          >
                            {where.text}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          ) : (
            <div className="rk-empty">The events of the selected session list here.</div>
          )}
        </aside>
      </div>
    </div>
  );
}
