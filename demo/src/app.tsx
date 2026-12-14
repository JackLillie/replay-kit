import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  HeatmapDashboard,
  InternalAdminShell,
  ReplayDashboard,
} from "../../dist/ui.mjs";
import {
  DEMO_FUNNEL_STAGES,
  DEMO_TRACKED_PATHS,
  getSharedDemoStore,
  installDemoFetchInterceptor,
  type DemoStoreStats,
  type SeedSessionBundle,
} from "./store";

type DemoTab = "sandbox" | "replays" | "heatmaps";

const store = getSharedDemoStore();
installDemoFetchInterceptor(store);

function getBaseDirectoryUrl(): string {
  const { origin, pathname } = window.location;
  const dir = pathname.endsWith("/")
    ? pathname.slice(0, -1)
    : pathname.slice(0, pathname.lastIndexOf("/"));
  return `${origin}${dir}`;
}

/** `?bare` hides the demo bar so captures show only what a host app would embed. */
const BARE = new URLSearchParams(window.location.search).has("bare");

function readTabFromHash(): DemoTab {
  const hash = window.location.hash.toLowerCase();
  if (hash.startsWith("#heatmaps")) return "heatmaps";
  if (hash.startsWith("#replays")) return "replays";
  return "sandbox";
}

function DemoApp() {
  const [tab, setTab] = useState<DemoTab>(() => readTabFromHash());
  const [stats, setStats] = useState<DemoStoreStats>(() => store.getStats());
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [sandboxKey, setSandboxKey] = useState<number>(1);
  const [dashboardNonce, setDashboardNonce] = useState<number>(1);
  const [seedLoaded, setSeedLoaded] = useState<boolean>(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const previewOrigin = useMemo(() => getBaseDirectoryUrl(), []);

  useEffect(() => {
    const unsub = store.subscribe((next) => setStats(next));
    return unsub;
  }, []);

  useEffect(() => {
    let active = true;
    fetch("./seed-sessions.json")
      .then((res) => (res.ok ? res.json() : []))
      .then((bundles: unknown) => {
        if (!active) return;
        if (Array.isArray(bundles) && bundles.length > 0) {
          store.loadSeedBundles(bundles as SeedSessionBundle[]);
          setDashboardNonce((n) => n + 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setSeedLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setTab(readTabFromHash());
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const flushSandboxFrame = useCallback(async () => {
    try {
      const win = iframeRef.current?.contentWindow;
      if (win) {
        win.dispatchEvent(new Event("pagehide"));
        await new Promise((resolve) => window.setTimeout(resolve, 180));
      }
    } catch {
      // Ignore
    }
  }, []);

  const switchTab = useCallback(
    async (next: DemoTab, focusLatestLive = false) => {
      if (tab === "sandbox" && next !== "sandbox") {
        await flushSandboxFrame();
      }
      if (focusLatestLive) {
        const latest = store.getStats().latestLiveSessionId;
        if (latest) setSelectedSessionId(latest);
      }
      const nextHash =
        next === "heatmaps"
          ? "#heatmaps"
          : next === "replays"
            ? "#replays"
            : "#sandbox";
      if (window.location.hash !== nextHash) {
        window.history.replaceState(null, "", nextHash);
      }
      setTab(next);
      setDashboardNonce((n) => n + 1);
    },
    [flushSandboxFrame, tab]
  );

  const handleReset = useCallback(() => {
    store.reset();
    setSelectedSessionId(null);
    setSandboxKey((k) => k + 1);
    setDashboardNonce((n) => n + 1);
  }, []);

  const onDashboards = tab !== "sandbox";

  return (
    <div className="demo-shell">
      <header className="demo-bar" hidden={BARE}>
        <div className="demo-id">
          <span className="demo-wordmark">replay-kit</span>
          <span className="demo-kind">demo, runs entirely in this tab</span>
        </div>

        <ol className="demo-steps" aria-label="Demo steps">
          <li>
            <button
              type="button"
              className="demo-step"
              aria-current={!onDashboards ? "step" : undefined}
              onClick={() => void switchTab("sandbox")}
            >
              1. Use the sample site
            </button>
          </li>
          <li>
            <button
              type="button"
              className="demo-step"
              aria-current={onDashboards ? "step" : undefined}
              onClick={() => void switchTab("replays", true)}
            >
              2. See what was recorded
            </button>
          </li>
        </ol>

        <div className="demo-meta">
          <span>
            {stats.sessions} {stats.sessions === 1 ? "session" : "sessions"} stored
          </span>
          <button type="button" className="demo-reset" onClick={handleReset}>
            Start over
          </button>
        </div>
      </header>

      {!onDashboards ? (
        <div className="demo-site">
          <div className="demo-brief">
            <p>
              <strong>Cairn Topo is a made-up shop.</strong> Everything you do on
              it is recorded by <code>replay-kit/web</code> into this tab’s
              memory. Click a “GPX v2” tag (it does nothing: a dead click), or
              hammer “Apply code” with a wrong code (a rage click).
            </p>
            <button
              type="button"
              className="demo-go"
              onClick={() => void switchTab("replays", true)}
            >
              Watch my session
            </button>
          </div>
          <iframe
            key={sandboxKey}
            ref={iframeRef}
            src="./plans.html"
            title="Cairn Topo sample site, recorded by replay-kit"
            className="demo-site-frame"
          />
        </div>
      ) : (
        <div className="demo-dash">
          <InternalAdminShell
            title="Cairn Topo internal"
            apiBasePath="/__demo_api/internal"
            replaysHref="#replays"
            heatmapsHref="#heatmaps"
            trackedPaths={DEMO_TRACKED_PATHS}
            funnelStages={DEMO_FUNNEL_STAGES}
            currentPath={tab === "heatmaps" ? "#heatmaps" : "#replays"}
          >
            {tab === "replays" ? (
              <ReplayDashboard
                key={`replays-${dashboardNonce}-${seedLoaded ? "1" : "0"}`}
                apiBasePath="/__demo_api/internal"
                heatmapsHref="#heatmaps"
                trackedPaths={DEMO_TRACKED_PATHS}
                funnelStages={DEMO_FUNNEL_STAGES}
                initialSessionId={selectedSessionId}
              />
            ) : (
              <HeatmapDashboard
                key={`heatmaps-${dashboardNonce}-${seedLoaded ? "1" : "0"}`}
                apiBasePath="/__demo_api/internal"
                trackedPaths={DEMO_TRACKED_PATHS}
                initialPath={DEMO_TRACKED_PATHS[0]}
                previewOrigin={previewOrigin}
              />
            )}
          </InternalAdminShell>
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("demo-root");
if (rootEl) {
  createRoot(rootEl).render(<DemoApp />);
}
