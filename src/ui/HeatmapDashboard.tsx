import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  HEATMAP_PREVIEW_PARAM,
  HEATMAP_VIEWPORT_PRESETS,
  type HeatmapSummaryResult,
  type ViewportBucket,
} from "../core";
import {
  FlameIcon,
  MonitorIcon,
  RefreshIcon,
  SmartphoneIcon,
  TabletIcon,
} from "./icons";
import { useReplayAdminContext } from "./InternalAdminShell";

const DEFAULT_TRACKED_PATHS = ["/"] as const;

export interface HeatmapDashboardProps {
  apiBasePath?: string;
  trackedPaths?: readonly string[];
  initialPath?: string;
  previewOrigin?: string;
}

export function HeatmapDashboard(props: HeatmapDashboardProps) {
  const ctx = useReplayAdminContext();
  const apiBasePath = (props.apiBasePath ?? ctx.apiBasePath).replace(/\/+$/, "");
  const trackedPaths =
    props.trackedPaths && props.trackedPaths.length > 0
      ? props.trackedPaths
      : ctx.trackedPaths.length > 0
        ? ctx.trackedPaths
        : DEFAULT_TRACKED_PATHS;

  const [path, setPath] = useState<string>(() => {
    const requested =
      props.initialPath ??
      (typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("path")
        : null);
    if (requested && trackedPaths.includes(requested)) return requested;
    return trackedPaths[0] ?? "/";
  });
  const [viewport, setViewport] = useState<ViewportBucket>("mobile");
  const [platform, setPlatform] = useState<string>("");
  const [days, setDays] = useState(7);
  const [opacity, setOpacity] = useState(0.75);
  const [data, setData] = useState<HeatmapSummaryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [iframeDocHeight, setIframeDocHeight] = useState(1800);

  const mountedRef = useRef(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const loadTimerRef = useRef<number | undefined>(undefined);
  const iframeDocHeightRef = useRef(iframeDocHeight);
  iframeDocHeightRef.current = iframeDocHeight;
  const getAuthHeadersRef = useRef(ctx.getAuthHeaders);
  getAuthHeadersRef.current = ctx.getAuthHeaders;

  const preset = HEATMAP_VIEWPORT_PRESETS[viewport];

  // Clean up timers, in-flight requests, and canvas GPU backing buffer on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (loadTimerRef.current !== undefined) {
        window.clearTimeout(loadTimerRef.current);
        loadTimerRef.current = undefined;
      }
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, []);

  // Reset iframe height baseline when switching path or viewport preset.
  useEffect(() => {
    setIframeDocHeight(preset.height);
    if (loadTimerRef.current !== undefined) {
      window.clearTimeout(loadTimerRef.current);
      loadTimerRef.current = undefined;
    }
  }, [path, preset.height, viewport]);

  const loadHeatmap = useCallback(async () => {
    abortRef.current?.abort();
    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    abortRef.current = controller;
    const reqId = ++reqIdRef.current;

    setLoading(true);
    setError(null);
    try {
      const headers = await getAuthHeadersRef.current();
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      const qs = new URLSearchParams({
        path,
        viewportBucket: viewport,
        days: String(days),
      });
      if (platform) qs.set("platform", platform);
      const res = await fetch(`${apiBasePath}/heatmaps?${qs.toString()}`, {
        headers,
        credentials: "same-origin",
        signal: controller?.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as HeatmapSummaryResult;
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setData(json);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      if (!mountedRef.current || reqId !== reqIdRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load heatmap");
    } finally {
      if (mountedRef.current && reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [apiBasePath, ctx.getAuthHeaders, days, path, platform, viewport]);

  useEffect(() => {
    void loadHeatmap();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadHeatmap]);

  const drawHeatmapCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !data) return;
    const width = preset.width;

    // Cross-origin previewOrigin throws SecurityError when accessing contentDocument.
    let doc: Document | null = null;
    let docScrollHeight = 0;
    let docScrollY = 0;
    try {
      doc = iframeRef.current?.contentDocument ?? null;
      docScrollHeight = doc?.documentElement?.scrollHeight || 0;
      docScrollY = doc?.defaultView?.scrollY || 0;
    } catch {
      doc = null;
    }

    const height = Math.max(
      preset.height,
      docScrollHeight || iframeDocHeightRef.current
    );
    if (height !== iframeDocHeightRef.current) {
      iframeDocHeightRef.current = height;
      setIframeDocHeight(height);
    }

    canvas.width = width;
    canvas.height = height;
    const drawCtx = canvas.getContext("2d");
    if (!drawCtx) return;
    drawCtx.clearRect(0, 0, width, height);

    // Memoize selector lookups & bounding rects per redraw to avoid 2000x DOM reflows.
    const rectCache = new Map<
      string,
      { left: number; top: number; width: number; height: number } | null
    >();

    const resolvePoint = (
      pt: HeatmapSummaryResult["points"][number]
    ): { x: number; y: number } | null => {
      if (doc && pt.targetKey && pt.targetKey !== "page") {
        let cached = rectCache.get(pt.targetKey);
        if (cached === undefined) {
          cached = null;
          try {
            const el = doc.querySelector(pt.targetKey);
            if (el) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) {
                cached = {
                  left: r.left,
                  top: r.top + docScrollY,
                  width: r.width,
                  height: r.height,
                };
              }
            }
          } catch {
            // Fall back to page coordinates
          }
          rectCache.set(pt.targetKey, cached);
        }
        if (cached) {
          const rx = pt.relX ?? 0.5;
          const ry = pt.relY ?? 0.5;
          return {
            x: cached.left + cached.width * rx,
            y: cached.top + cached.height * ry,
          };
        }
      }
      if (pt.pageXRatio !== null && pt.pageY !== null) {
        return { x: pt.pageXRatio * width, y: pt.pageY };
      }
      return null;
    };

    const radius = viewport === "mobile" ? 24 : 30;
    for (const pt of data.points) {
      const pos = resolvePoint(pt);
      if (!pos) continue;
      const grad = drawCtx.createRadialGradient(
        pos.x,
        pos.y,
        2,
        pos.x,
        pos.y,
        radius
      );
      if (pt.kind === "rage_click" || pt.kind === "rage_tap") {
        grad.addColorStop(0, "rgba(239, 68, 68, 0.72)");
        grad.addColorStop(0.5, "rgba(249, 115, 22, 0.36)");
        grad.addColorStop(1, "rgba(249, 115, 22, 0)");
      } else if (pt.kind === "dead_click") {
        grad.addColorStop(0, "rgba(250, 204, 21, 0.62)");
        grad.addColorStop(0.5, "rgba(234, 179, 8, 0.25)");
        grad.addColorStop(1, "rgba(234, 179, 8, 0)");
      } else {
        grad.addColorStop(0, "rgba(124, 58, 237, 0.55)");
        grad.addColorStop(0.45, "rgba(56, 189, 248, 0.26)");
        grad.addColorStop(1, "rgba(56, 189, 248, 0)");
      }
      drawCtx.fillStyle = grad;
      drawCtx.beginPath();
      drawCtx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
      drawCtx.fill();
    }

    if (data.avgFoldPx > 0 && data.avgFoldPx < height) {
      drawCtx.save();
      drawCtx.setLineDash([8, 6]);
      drawCtx.strokeStyle = "rgba(250, 204, 21, 0.85)";
      drawCtx.lineWidth = 2;
      drawCtx.beginPath();
      drawCtx.moveTo(0, data.avgFoldPx);
      drawCtx.lineTo(width, data.avgFoldPx);
      drawCtx.stroke();
      drawCtx.fillStyle = "rgba(15, 23, 42, 0.88)";
      drawCtx.fillRect(8, data.avgFoldPx - 22, 134, 18);
      drawCtx.fillStyle = "#FDE047";
      drawCtx.font = "600 11px system-ui, sans-serif";
      drawCtx.fillText(`Avg fold (${data.avgFoldPx}px)`, 14, data.avgFoldPx - 9);
      drawCtx.restore();
    }
  }, [data, preset.height, preset.width, viewport]);

  const drawHeatmapCanvasRef = useRef(drawHeatmapCanvas);
  drawHeatmapCanvasRef.current = drawHeatmapCanvas;

  useEffect(() => {
    drawHeatmapCanvas();
  }, [drawHeatmapCanvas]);

  const isWebPath = path.startsWith("/");
  const previewSrc = isWebPath
    ? `${(props.previewOrigin ?? "").replace(/\/+$/, "")}${path}?${HEATMAP_PREVIEW_PARAM}=1`
    : "";

  return (
    <div className="rk-workspace">
      <div className="rk-toolbar">
        <select
          value={path}
          onChange={(e) => setPath(e.target.value)}
          className="rk-select"
        >
          {trackedPaths.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>

        <div className="rk-segmented">
          <button
            type="button"
            onClick={() => setViewport("mobile")}
            className={viewport === "mobile" ? "rk-active" : ""}
          >
            <SmartphoneIcon size={13} />
            mobile
          </button>
          <button
            type="button"
            onClick={() => setViewport("tablet")}
            className={viewport === "tablet" ? "rk-active" : ""}
          >
            <TabletIcon size={13} />
            tablet
          </button>
          <button
            type="button"
            onClick={() => setViewport("desktop")}
            className={viewport === "desktop" ? "rk-active" : ""}
          >
            <MonitorIcon size={13} />
            desktop
          </button>
        </div>

        <select
          value={platform}
          onChange={(e) => setPlatform(e.target.value)}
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

        <label className="rk-check">
          Opacity
          <input
            type="range"
            min={0.15}
            max={1}
            step={0.05}
            value={opacity}
            onChange={(e) => setOpacity(Number(e.target.value))}
            style={{ width: 80 }}
          />
        </label>

        <div className="rk-toolbar-right">
          {data ? (
            <span
              style={{
                color: "#94A3B8",
                display: "inline-flex",
                alignItems: "center",
                gap: 10,
              }}
            >
              <span>{data.totalSessions} sessions</span>
              <span>{data.totalClicks} clicks</span>
              <span style={{ color: "#F87171" }}>
                {data.totalRageClicks} rage
              </span>
              <span style={{ color: "#FCD34D" }}>
                {data.totalDeadClicks} dead
              </span>
            </span>
          ) : null}
          <button
            type="button"
            className="rk-btn"
            onClick={() => void loadHeatmap()}
          >
            <RefreshIcon size={13} />
            Refresh
          </button>
        </div>
      </div>

      {error ? <div className="rk-error">{error}</div> : null}

      <div className="rk-grid-2">
        <div className="rk-heatmap-stage">
          <div
            className="rk-heatmap-frame"
            style={{ width: preset.width, height: iframeDocHeight }}
          >
            {isWebPath ? (
              <iframe
                ref={iframeRef}
                key={`${path}-${viewport}`}
                src={previewSrc}
                title={`Heatmap preview ${path}`}
                onLoad={() => {
                  if (loadTimerRef.current !== undefined) {
                    window.clearTimeout(loadTimerRef.current);
                  }
                  loadTimerRef.current = window.setTimeout(() => {
                    loadTimerRef.current = undefined;
                    if (mountedRef.current) drawHeatmapCanvasRef.current();
                  }, 450);
                }}
                style={{
                  width: preset.width,
                  height: iframeDocHeight,
                  border: 0,
                  background: "#fff",
                }}
              />
            ) : (
              <div
                style={{
                  width: preset.width,
                  height: preset.height,
                  background: "#0F172A",
                  color: "#94A3B8",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 13,
                }}
              >
                Mobile screen canvas: {path}
              </div>
            )}
            <canvas
              ref={canvasRef}
              className="rk-heatmap-canvas"
              style={{ opacity }}
            />
          </div>
        </div>

        <aside className="rk-pane-right">
          {loading ? (
            <div style={{ fontSize: 12, color: "#94A3B8" }}>
              Loading heatmap metrics…
            </div>
          ) : !data ? null : (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>
                  Scroll Depth
                </div>
                {data.scrollDepthBands.map((b) => (
                  <div key={b.depthPct}>
                    <div
                      className="rk-row-between"
                      style={{
                        fontSize: 11,
                        color: "#CBD5E1",
                        marginBottom: 3,
                      }}
                    >
                      <span>{b.depthPct}% depth</span>
                      <span>
                        {b.reachPct}% ({b.sessionsReached})
                      </span>
                    </div>
                    <div className="rk-bar-track">
                      <div
                        className="rk-bar-fill"
                        style={{ width: `${b.reachPct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: "#fff",
                    display: "flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <FlameIcon size={14} />
                  Top Clicked Targets ({data.clickClusters.length})
                </div>
                {data.clickClusters.length === 0 ? (
                  <div style={{ fontSize: 12, color: "#64748B" }}>
                    No clicks recorded for this filter yet.
                  </div>
                ) : (
                  <ul
                    className="rk-list"
                    style={{ display: "flex", flexDirection: "column", gap: 6 }}
                  >
                    {data.clickClusters.slice(0, 15).map((c) => (
                      <li key={c.targetKey} className="rk-card">
                        <div
                          className="rk-mono rk-truncate"
                          style={{ fontSize: 11, color: "#E2E8F0" }}
                          title={c.targetKey}
                        >
                          {c.targetKey}
                        </div>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 8,
                            fontSize: 11,
                            color: "#94A3B8",
                          }}
                        >
                          <span style={{ color: "#fff", fontWeight: 600 }}>
                            {c.clicks} clicks
                          </span>
                          {c.rageClicks > 0 ? (
                            <span style={{ color: "#F87171" }}>
                              {c.rageClicks} rage
                            </span>
                          ) : null}
                          {c.deadClicks > 0 ? (
                            <span style={{ color: "#FCD34D" }}>
                              {c.deadClicks} dead
                            </span>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {data.sections.length > 0 ? (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 8 }}
                >
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>
                    Section Reach &amp; Dwell
                  </div>
                  <ul
                    className="rk-list"
                    style={{ display: "flex", flexDirection: "column", gap: 6 }}
                  >
                    {data.sections.map((s) => (
                      <li key={s.sectionKey} className="rk-card">
                        <div className="rk-row-between">
                          <span style={{ color: "#E2E8F0", fontWeight: 500 }}>
                            {s.sectionKey}
                          </span>
                          <span
                            style={{
                              color: "#94A3B8",
                              display: "inline-flex",
                              gap: 8,
                            }}
                          >
                            <span>{s.reachPct}%</span>
                            <span>{(s.avgDwellMs / 1000).toFixed(1)}s</span>
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
