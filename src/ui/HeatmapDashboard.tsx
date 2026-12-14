import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  HEATMAP_PREVIEW_PARAM,
  HEATMAP_VIEWPORT_PRESETS,
  type HeatmapSummaryResult,
  type ViewportBucket,
} from "../core";
import { prettyTarget } from "./helpers";
import {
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
  const [fit, setFit] = useState(1);
  const [offPage, setOffPage] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const mountedRef = useRef(true);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reqIdRef = useRef(0);
  const loadTimerRef = useRef<number | undefined>(undefined);
  // False while the page preview is loading, so nothing is measured against a blank frame.
  const previewReadyRef = useRef(false);
  const iframeDocHeightRef = useRef(iframeDocHeight);
  iframeDocHeightRef.current = iframeDocHeight;
  const getAuthHeadersRef = useRef(ctx.getAuthHeaders);
  getAuthHeadersRef.current = ctx.getAuthHeaders;

  const preset = HEATMAP_VIEWPORT_PRESETS[viewport];

  // Start on the screen size the viewer is using themselves.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const w = window.innerWidth;
    setViewport(w >= 1024 ? "desktop" : w >= 700 ? "tablet" : "mobile");
  }, []);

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
    previewReadyRef.current = false;
    if (loadTimerRef.current !== undefined) {
      window.clearTimeout(loadTimerRef.current);
      loadTimerRef.current = undefined;
    }
  }, [path, preset.height, viewport]);

  // Scale the preview down so a 1440px desktop preset fits a narrower pane.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const pad = 32;
      const avail = Math.max(120, stage.clientWidth - pad);
      setFit(Math.max(0.2, Math.min(1, avail / preset.width)));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(measure);
    obs.observe(stage);
    return () => obs.disconnect();
  }, [preset.width]);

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
    if (doc && !previewReadyRef.current) {
      // The preview has not finished loading: its elements are not there to place clicks on yet.
      setOffPage((prev) => (prev === 0 ? prev : 0));
      return;
    }

    // Memoize selector lookups & bounding rects per redraw to avoid 2000x DOM reflows.
    const rectCache = new Map<
      string,
      { left: number; top: number; width: number; height: number; field: boolean } | null
    >();

    let missing = 0;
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
                  field: /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName),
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
        // The element is not in this view of the page (a later step, a dialog).
        // Plotting it by old page coordinates would put it somewhere wrong.
        missing += 1;
        return null;
      }
      if (pt.pageXRatio !== null && pt.pageY !== null) {
        return { x: pt.pageXRatio * width, y: pt.pageY };
      }
      return null;
    };

    if (data.avgFoldPx > 0 && data.avgFoldPx < height) {
      drawCtx.save();
      drawCtx.setLineDash([6, 6]);
      drawCtx.strokeStyle = "rgba(20, 24, 28, 0.6)";
      drawCtx.lineWidth = 1.5;
      drawCtx.beginPath();
      drawCtx.moveTo(0, data.avgFoldPx);
      drawCtx.lineTo(width, data.avgFoldPx);
      drawCtx.stroke();
      const foldLabel = `Average fold, ${data.avgFoldPx}px`;
      drawCtx.font = "600 12px system-ui, sans-serif";
      const labelW = Math.ceil(drawCtx.measureText(foldLabel).width) + 14;
      drawCtx.fillStyle = "#14181C";
      drawCtx.fillRect(8, data.avgFoldPx - 24, labelW, 20);
      drawCtx.fillStyle = "#FFFFFF";
      drawCtx.fillText(foldLabel, 15, data.avgFoldPx - 10);
      drawCtx.restore();
    }

    const radius = viewport === "mobile" ? 24 : 30;
    // Ordinary clicks first, then dead clicks, then rage clicks, so problems stay visible.
    const weight = (kind: string) =>
      kind === "rage_click" || kind === "rage_tap" ? 2 : kind === "dead_click" ? 1 : 0;
    const ordered = [...data.points].sort((a, b) => weight(a.kind) - weight(b.kind));
    const problems: Array<{ x: number; y: number; rage: boolean }> = [];
    for (const pt of ordered) {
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
        grad.addColorStop(0, "rgba(200, 40, 30, 0.58)");
        grad.addColorStop(0.5, "rgba(200, 40, 30, 0.28)");
        grad.addColorStop(1, "rgba(200, 40, 30, 0)");
      } else if (pt.kind === "dead_click") {
        grad.addColorStop(0, "rgba(224, 142, 11, 0.56)");
        grad.addColorStop(0.5, "rgba(224, 142, 11, 0.26)");
        grad.addColorStop(1, "rgba(224, 142, 11, 0)");
      } else {
        // A light core keeps clicks visible on dark buttons as well as on white.
        grad.addColorStop(0, "rgba(186, 214, 255, 0.95)");
        grad.addColorStop(0.2, "rgba(31, 111, 235, 0.66)");
        grad.addColorStop(0.55, "rgba(31, 111, 235, 0.24)");
        grad.addColorStop(1, "rgba(31, 111, 235, 0)");
      }
      drawCtx.fillStyle = grad;
      drawCtx.beginPath();
      drawCtx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
      drawCtx.fill();
      if (weight(pt.kind) > 0) problems.push({ ...pos, rage: weight(pt.kind) === 2 });
    }
    // Problem clicks also get a ring, so they never blend into the clicks under them
    // and the text they sit on stays readable through the middle.
    for (const p of problems) {
      drawCtx.beginPath();
      drawCtx.arc(p.x, p.y, 7, 0, Math.PI * 2);
      drawCtx.lineWidth = 5;
      drawCtx.strokeStyle = "#FFFFFF";
      drawCtx.stroke();
      drawCtx.lineWidth = 2.5;
      drawCtx.strokeStyle = p.rage ? "#C8281E" : "#E08E0B";
      drawCtx.stroke();
    }
    // Number the five most clicked elements, matching the table beside the page.
    if (doc) {
      drawCtx.font = "600 11px system-ui, sans-serif";
      drawCtx.textAlign = "center";
      drawCtx.textBaseline = "middle";
      data.clickClusters.slice(0, 5).forEach((c, i) => {
        const rect = rectCache.get(c.targetKey);
        if (!rect) return;
        const right = rect.left + rect.width;
        const midY = rect.top + rect.height / 2;
        let x: number;
        let y: number;
        if (rect.field) {
          // A form field: inside its right end, clear of the label above and the text typed in it.
          x = right - 15;
          y = midY;
        } else if (rect.width >= 260) {
          // A wide row or full-width button: tucked inside its top-left corner.
          x = rect.left + 12;
          y = rect.top + 12;
        } else if (rect.height < 30) {
          // A small tag or link: beside it, on whichever side has room.
          x = right + 13 <= width - 10 ? right + 13 : rect.left - 13;
          y = midY;
        } else {
          // A button: just above its right end, clear of its label and the heat on it.
          x = right - 9;
          y = rect.top - 13;
        }
        x = Math.min(width - 10, Math.max(10, x));
        y = Math.max(10, y);
        drawCtx.fillStyle = "#FFFFFF";
        drawCtx.fillRect(x - 10, y - 10, 20, 20);
        drawCtx.fillStyle = "#14181C";
        drawCtx.fillRect(x - 9, y - 9, 18, 18);
        drawCtx.fillStyle = "#FFFFFF";
        drawCtx.fillText(String(i + 1), x, y + 0.5);
      });
      drawCtx.textAlign = "start";
      drawCtx.textBaseline = "alphabetic";
    }
    setOffPage((prev) => (prev === missing ? prev : missing));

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

  const frameH = isWebPath ? iframeDocHeight : preset.height;

  return (
    <div className="rk-workspace">
      <div className={`rk-toolbar${filtersOpen ? " rk-filters-open" : ""}`}>
        <button
          type="button"
          className="rk-btn rk-filters-toggle"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
        >
          Filters
        </button>
        <div className="rk-filters">
          <select
            value={path}
            onChange={(e) => setPath(e.target.value)}
            className="rk-select"
            aria-label="Page"
          >
            {trackedPaths.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <div className="rk-segmented" role="group" aria-label="Screen size">
            <button
              type="button"
              onClick={() => setViewport("mobile")}
              aria-pressed={viewport === "mobile"}
              className={viewport === "mobile" ? "rk-active" : ""}
            >
              <SmartphoneIcon size={13} />
              Phone
            </button>
            <button
              type="button"
              onClick={() => setViewport("tablet")}
              aria-pressed={viewport === "tablet"}
              className={viewport === "tablet" ? "rk-active" : ""}
            >
              <TabletIcon size={13} />
              Tablet
            </button>
            <button
              type="button"
              onClick={() => setViewport("desktop")}
              aria-pressed={viewport === "desktop"}
              className={viewport === "desktop" ? "rk-active" : ""}
            >
              <MonitorIcon size={13} />
              Desktop
            </button>
          </div>

          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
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

          <label className="rk-check">
            Heat strength
            <input
              type="range"
              min={0.15}
              max={1}
              step={0.05}
              value={opacity}
              onChange={(e) => setOpacity(Number(e.target.value))}
              style={{ width: 84 }}
            />
          </label>
        </div>

        <div className="rk-toolbar-stats">
          {data ? (
            <>
              <span>
                {data.totalSessions} {data.totalSessions === 1 ? "session" : "sessions"}
              </span>
              <span>{data.totalClicks} clicks</span>
              <span className={data.totalRageClicks > 0 ? "rk-rage" : ""}>
                {data.totalRageClicks} rage
              </span>
              <span className={data.totalDeadClicks > 0 ? "rk-dead" : ""}>
                {data.totalDeadClicks} dead
              </span>
            </>
          ) : null}
        </div>
        <button
          type="button"
          className="rk-btn rk-toolbar-refresh"
          onClick={() => void loadHeatmap()}
        >
          <RefreshIcon size={13} />
          Refresh
        </button>
      </div>

      {error ? (
        <div className="rk-error" role="alert">
          Could not load: {error}. Check the API route and press Refresh.
        </div>
      ) : null}

      <div className="rk-grid-heat">
        <div className="rk-heat-stage" ref={stageRef}>
          <div
            className="rk-heat-fit"
            style={{
              width: Math.round(preset.width * fit),
              height: Math.round(frameH * fit),
            }}
          >
            <div
              className="rk-heat-frame"
              style={{
                width: preset.width,
                height: frameH,
                transform: `scale(${fit})`,
              }}
            >
              {isWebPath ? (
                <iframe
                  ref={iframeRef}
                  key={`${path}-${viewport}`}
                  src={previewSrc}
                  title={`Page preview for ${path}`}
                  onLoad={() => {
                    if (loadTimerRef.current !== undefined) {
                      window.clearTimeout(loadTimerRef.current);
                    }
                    loadTimerRef.current = window.setTimeout(() => {
                      loadTimerRef.current = undefined;
                      previewReadyRef.current = true;
                      if (mountedRef.current) drawHeatmapCanvasRef.current();
                    }, 450);
                  }}
                  style={{
                    width: preset.width,
                    height: iframeDocHeight,
                    border: 0,
                    background: "#fff",
                    display: "block",
                  }}
                />
              ) : (
                <div
                  className="rk-heat-native"
                  style={{ width: preset.width, height: preset.height }}
                >
                  Native screen “{path}”. Taps are plotted by position; there is
                  no page preview for app screens.
                </div>
              )}
              <canvas
                ref={canvasRef}
                className="rk-heat-canvas"
                style={{ opacity }}
              />
            </div>
          </div>
        </div>

        <aside className="rk-pane-side" aria-label="Heatmap numbers">
          <ul className="rk-key" aria-label="Colour key">
            <li>
              <span className="rk-swatch" style={{ background: "#1F6FEB" }} />
              Clicks
            </li>
            <li>
              <span className="rk-swatch-pin" style={{ borderColor: "#C8281E" }} />
              Rage clicks
            </li>
            <li>
              <span className="rk-swatch-pin" style={{ borderColor: "#E08E0B" }} />
              Dead clicks
            </li>
            <li>
              <span className="rk-swatch-line" />
              Average fold
            </li>
          </ul>

          {loading ? (
            <div className="rk-empty">Loading the heatmap…</div>
          ) : !data ? null : (
            <>
              <h2 className="rk-side-title">Most clicked</h2>
              {data.clickClusters.length === 0 ? (
                <div className="rk-empty">
                  No clicks for these filters. Try a longer period or another
                  screen size.
                </div>
              ) : (
                <table className="rk-table">
                  <thead>
                    <tr>
                      <th>Element</th>
                      <th className="rk-num">Clicks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.clickClusters.slice(0, 15).map((c, i) => {
                      const el = prettyTarget(c.targetKey);
                      return (
                        <tr key={c.targetKey}>
                          <td
                            className={el.isSelector ? "rk-wrap rk-code" : "rk-wrap"}
                            title={c.targetKey}
                          >
                            {i < 5 ? <span className="rk-rank">{i + 1}</span> : null}
                            {el.text}
                          </td>
                          <td className="rk-num" style={{ whiteSpace: "nowrap" }}>
                            {c.clicks}
                            {c.rageClicks > 0 ? (
                              <span className="rk-rage"> {c.rageClicks} rage</span>
                            ) : null}
                            {c.deadClicks > 0 ? (
                              <span className="rk-dead"> {c.deadClicks} dead</span>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}

              {offPage > 0 ? (
                <p className="rk-side-note">
                  {offPage} {offPage === 1 ? "click was" : "clicks were"} on
                  something that is not in this view of the page (a later step
                  or a dialog), so {offPage === 1 ? "it is" : "they are"} counted
                  above but not drawn.
                </p>
              ) : null}

              <h2 className="rk-side-title">How far people scrolled</h2>
              <table className="rk-table rk-table-tight">
                <thead>
                  <tr>
                    <th>Depth</th>
                    <th>Sessions that got there</th>
                  </tr>
                </thead>
                <tbody>
                  {data.scrollDepthBands
                    .filter((b) => b.depthPct >= 25)
                    .map((b) => (
                      <tr key={b.depthPct}>
                        <td style={{ width: 64 }}>{b.depthPct}%</td>
                        <td>
                          <span className="rk-reach">
                            <span>
                              {Math.round(b.reachPct)}% ({b.sessionsReached})
                            </span>
                            <span className="rk-bar">
                              <i style={{ width: `${b.reachPct}%` }} />
                            </span>
                          </span>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>

              {data.sections.length > 0 ? (
                <>
                  <h2 className="rk-side-title">Sections seen</h2>
                  <table className="rk-table">
                    <thead>
                      <tr>
                        <th>Section</th>
                        <th className="rk-num">Reached</th>
                        <th className="rk-num">Avg time</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.sections.map((s) => (
                        <tr key={s.sectionKey}>
                          <td className="rk-wrap">{s.sectionKey}</td>
                          <td className="rk-num">{Math.round(s.reachPct)}%</td>
                          <td className="rk-num">
                            {(s.avgDwellMs / 1000).toFixed(1)}s
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              ) : null}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
