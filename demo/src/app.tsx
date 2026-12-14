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

  return (
    <div className="demo-shell">
      <header className="demo-bar">
        <div className="demo-bar-left">
          <span className="demo-title">replay-kit</span>
          <span className="demo-subtitle">Client-only demo</span>
        </div>

        <nav className="demo-tabs" aria-label="Demo views">
          <button
            type="button"
            className={tab === "sandbox" ? "demo-tab demo-tab-active" : "demo-tab"}
            onClick={() => void switchTab("sandbox")}
          >
            Sample page
          </button>
          <button
            type="button"
            className={tab === "replays" ? "demo-tab demo-tab-active" : "demo-tab"}
            onClick={() => void switchTab("replays")}
          >
            Session replays
          </button>
          <button
            type="button"
            className={tab === "heatmaps" ? "demo-tab demo-tab-active" : "demo-tab"}
            onClick={() => void switchTab("heatmaps")}
          >
            Heatmaps
          </button>
        </nav>

        <div className="demo-bar-right">
          <span className="demo-stat">
            {stats.sessions} sessions, {stats.events} events
          </span>
          <button
            type="button"
            className="demo-reset-btn"
            onClick={handleReset}
          >
            Reset
          </button>
        </div>
      </header>

      {tab === "sandbox" ? (
        <div className="demo-sandbox-stage">
          <div className="demo-banner">
            <p>
              Interact with this sample product page. Real <code>replay-kit/web</code>{" "}
              code records DOM snapshots, clicks, dead clicks, rage clicks, and scroll
              depth straight into an in-browser store.
            </p>
            <button
              type="button"
              className="demo-inspect-btn"
              onClick={() => void switchTab("replays", true)}
            >
              Inspect recording
            </button>
          </div>
          <iframe
            key={sandboxKey}
            ref={iframeRef}
            src="./sandbox.html"
            title="Cairn Topo sample page recorded by replay-kit/web"
            className="demo-sandbox-iframe"
          />
        </div>
      ) : (
        <div className="demo-dashboard-stage">
          <InternalAdminShell
            title="Cairn Topo Analytics"
            accentColor="#1D5B41"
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
                accentColor="#1D5B41"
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
