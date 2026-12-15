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
  const [showAllClicked, setShowAllClicked] = useState(false);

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
      {
        left: number;
        top: number;
        width: number;
        height: number;
        field: boolean;
        el: Element;
      } | null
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
                  el,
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
      const k = 1 / Math.max(0.2, fit);
      drawCtx.font = `600 ${11 * k}px system-ui, sans-serif`;
      const labelW = Math.ceil(drawCtx.measureText(foldLabel).width) + 12 * k;
      drawCtx.fillStyle = "#14181C";
      drawCtx.fillRect(6 * k, data.avgFoldPx - 22 * k, labelW, 18 * k);
      drawCtx.fillStyle = "#FFFFFF";
      drawCtx.fillText(foldLabel, 12 * k, data.avgFoldPx - 9.5 * k);
      drawCtx.restore();
    }

    const radius = viewport === "mobile" ? 24 : 30;
    // Marks keep the same size on screen however far the preview is scaled down.
    const unit = 1 / Math.max(0.2, fit);
    const weight = (kind: string) =>
      kind === "rage_click" || kind === "rage_tap" ? 2 : kind === "dead_click" ? 1 : 0;
    const clicksOn = new Map<string, number>();
    for (const c of data.clickClusters) clicksOn.set(c.targetKey, c.clicks);
    const placed: Array<{ x: number; y: number; w: number; n: number }> = [];
    for (const pt of data.points) {
      const pos = resolvePoint(pt);
      if (pos) {
        placed.push({ ...pos, w: weight(pt.kind), n: clicksOn.get(pt.targetKey ?? "") ?? 1 });
      }
    }
    const blob = (x: number, y: number, stops: Array<[number, string]>, r = radius) => {
      const grad = drawCtx.createRadialGradient(x, y, 2, x, y, r);
      for (const [at, colour] of stops) grad.addColorStop(at, colour);
      drawCtx.fillStyle = grad;
      drawCtx.beginPath();
      drawCtx.arc(x, y, r, 0, Math.PI * 2);
      drawCtx.fill();
    };
    // Ordinary clicks: the more clicks an element took, the wider its heat spreads, and
    // clicks on the same spot build up to solid. The light core shows on dark buttons too.
    for (const p of placed) {
      if (p.w !== 0) continue;
      const spread = Math.min(1.9, 1 + 0.25 * Math.log2(Math.max(1, p.n)));
      blob(
        p.x,
        p.y,
        [
          [0, "rgba(196, 220, 255, 0.85)"],
          [0.16 / spread, "rgba(31, 111, 235, 0.5)"],
          [0.55, "rgba(31, 111, 235, 0.17)"],
          [1, "rgba(31, 111, 235, 0)"],
        ],
        radius * spread
      );
    }
    // Clear the blue from under problem clicks, so red reads as red and amber as amber.
    const problems = placed.filter((p) => p.w > 0).sort((a, b) => a.w - b.w);
    drawCtx.globalCompositeOperation = "destination-out";
    for (const p of problems) {
      blob(p.x, p.y, [
        [0, "rgba(0, 0, 0, 0.92)"],
        [0.6, "rgba(0, 0, 0, 0.55)"],
        [1, "rgba(0, 0, 0, 0)"],
      ]);
    }
    drawCtx.globalCompositeOperation = "source-over";
    for (const p of problems) {
      blob(
        p.x,
        p.y,
        p.w === 2
          ? [
              [0, "rgba(200, 40, 30, 0.58)"],
              [0.5, "rgba(200, 40, 30, 0.28)"],
              [1, "rgba(200, 40, 30, 0)"],
            ]
          : [
              [0, "rgba(224, 142, 11, 0.56)"],
              [0.5, "rgba(224, 142, 11, 0.26)"],
              [1, "rgba(224, 142, 11, 0)"],
            ]
      );
    }
    // Each problem click also gets a ring, which leaves the text under it readable.
    for (const p of problems) {
      drawCtx.beginPath();
      drawCtx.arc(p.x, p.y, 6 * unit, 0, Math.PI * 2);
      drawCtx.lineWidth = 4.5 * unit;
      drawCtx.strokeStyle = "#FFFFFF";
      drawCtx.stroke();
      drawCtx.lineWidth = 2.2 * unit;
      drawCtx.strokeStyle = p.w === 2 ? "#C8281E" : "#E08E0B";
      drawCtx.stroke();
    }
    // Number the five most clicked elements, matching the table beside the page.
    if (doc) {
      const half = 8.5 * unit;
      const gap = 4 * unit;
      const taken: Array<{ x: number; y: number }> = [];
      const pageDoc = doc;
      // A spot is free when the number would cover no text, control or other number.
      const isFree = (el: Element, cx: number, cy: number): boolean => {
        if (cx - half < 1 || cx + half > width - 1 || cy - half < 1 || cy + half > height - 1) {
          return false;
        }
        if (taken.some((t) => Math.abs(t.x - cx) < half * 2 + 2 && Math.abs(t.y - cy) < half * 2 + 2)) {
          return false;
        }
        const vy = cy - docScrollY;
        // Another clicked element under the spot rules it out straight away.
        for (const other of rectCache.values()) {
          if (!other || other.el === el || other.el.contains(el)) continue;
          if (
            other.left < cx + half &&
            other.left + other.width > cx - half &&
            other.top < cy + half &&
            other.top + other.height > cy - half
          ) {
            return false;
          }
        }
        const probes: Array<[number, number]> = [];
        for (const dx of [-half, 0, half]) {
          for (const dy of [-half, 0, half]) probes.push([cx + dx, vy + dy]);
        }
        const seen = new Set<Element>();
        for (const [px, py] of probes) {
          let hit: Element | null = null;
          try {
            hit = pageDoc.elementFromPoint(px, py);
          } catch {
            return false;
          }
          if (!hit) return false;
          if (hit === pageDoc.body || hit === pageDoc.documentElement) continue;
          if (hit === el) return false;
          if (hit.contains(el)) continue; // a shared container: empty space
          if (seen.has(hit)) continue;
          seen.add(hit);
          if (/^(INPUT|TEXTAREA|SELECT|BUTTON|A|IMG|SVG|CANVAS|VIDEO|SUMMARY)$/i.test(hit.tagName)) {
            return false;
          }
          // Otherwise only its text counts: a block's box often runs wider than its words.
          try {
            const range = pageDoc.createRange();
            range.selectNodeContents(hit);
            const rects = range.getClientRects();
            for (let i = 0; i < rects.length; i++) {
              const r = rects[i];
              if (
                r.left < cx + half &&
                r.right > cx - half &&
                r.top < vy + half &&
                r.bottom > vy - half
              ) {
                return false;
              }
            }
          } catch {
            return false;
          }
        }
        return true;
      };
      drawCtx.font = `600 ${11 * unit}px system-ui, sans-serif`;
      drawCtx.textAlign = "center";
      drawCtx.textBaseline = "middle";
      data.clickClusters.slice(0, 5).forEach((c, i) => {
        const rect = rectCache.get(c.targetKey);
        if (!rect) return;
        const right = rect.left + rect.width;
        const midY = rect.top + rect.height / 2;
        // Outside the element first: above its right end, beside it, above its left end, under it.
        const bottom = rect.top + rect.height;
        const outside: Array<[number, number]> = [
          [right - half, rect.top - half - gap],
          [right + half + gap, midY],
          [rect.left - half - gap, midY],
          [rect.left + half, rect.top - half - gap],
          [right - half, bottom + half + gap],
          [rect.left + half, bottom + half + gap],
        ];
        let spot = outside.find(([cx, cy]) => isFree(rect.el, cx, cy));
        if (!spot) {
          // No room around it: inside a field's right end, or inside the element's corner.
          spot = rect.field
            ? [right - half - gap, midY]
            : [rect.left + half + gap, rect.top + half + gap];
        }
        const x = Math.min(width - half - 1, Math.max(half + 1, spot[0]));
        const y = Math.max(half + 1, spot[1]);
        taken.push({ x, y });
        drawCtx.fillStyle = "#FFFFFF";
        drawCtx.fillRect(x - half - unit, y - half - unit, (half + unit) * 2, (half + unit) * 2);
        drawCtx.fillStyle = "#14181C";
        drawCtx.fillRect(x - half, y - half, half * 2, half * 2);
        drawCtx.fillStyle = "#FFFFFF";
        drawCtx.fillText(String(i + 1), x, y + 0.5 * unit);
      });
      drawCtx.textAlign = "start";
      drawCtx.textBaseline = "alphabetic";
    }
    setOffPage((prev) => (prev === missing ? prev : missing));

  }, [data, fit, preset.height, preset.width, viewport]);

  const drawHeatmapCanvasRef = useRef(drawHeatmapCanvas);
  drawHeatmapCanvasRef.current = drawHeatmapCanvas;

  useEffect(() => {
    drawHeatmapCanvas();
  }, [drawHeatmapCanvas]);

  // The preview grows to the page's full height after its first draw; draw again once it
  // has, so every element is on screen to be measured.
  useEffect(() => {
    drawHeatmapCanvasRef.current();
  }, [iframeDocHeight]);

  const isWebPath = (!platform || platform === "web") && path.startsWith("/");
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
        <span className="rk-filters-summary">
          {path},{" "}
          {viewport === "mobile" ? "phone" : viewport === "tablet" ? "tablet" : "desktop"},{" "}
          {days === 1 ? "24 hours" : `${days} days`}
        </span>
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
            <option value="macos">macOS</option>
            <option value="windows">Windows</option>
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
          <p className="rk-heat-hint">Scroll the page above to see the rest of it.</p>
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
                    {data.clickClusters.slice(0, showAllClicked ? 50 : 5).map((c, i) => {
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
              {data.clickClusters.length > 5 ? (
                <button
                  type="button"
                  className="rk-btn rk-side-more"
                  aria-expanded={showAllClicked}
                  onClick={() => setShowAllClicked((v) => !v)}
                >
                  {showAllClicked
                    ? "Show the top 5"
                    : `Show all ${Math.min(50, data.clickClusters.length)}`}
                </button>
              ) : null}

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
