import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { DEFAULT_FUNNEL_STAGES } from "../core";
import { FlameIcon, PlayCircleIcon, ShieldIcon } from "./icons";
import { REPLAY_KIT_UI_CSS } from "./styles";

export interface InternalAdminContextValue {
  apiBasePath: string;
  replaysHref: string;
  heatmapsHref: string;
  trackedPaths: readonly string[];
  funnelStages: readonly string[];
  getAuthHeaders: () => Promise<Record<string, string>>;
}

const InternalAdminContext = createContext<InternalAdminContextValue>({
  apiBasePath: "/api/internal",
  replaysHref: "/internal/replays",
  heatmapsHref: "/internal/heatmaps",
  trackedPaths: ["/"],
  funnelStages: DEFAULT_FUNNEL_STAGES,
  getAuthHeaders: async () => ({}),
});

export function useReplayAdminContext(): InternalAdminContextValue {
  return useContext(InternalAdminContext);
}

export interface InternalAdminShellProps {
  children: React.ReactNode;
  title?: string;
  accentColor?: string;
  apiBasePath?: string;
  replaysHref?: string;
  heatmapsHref?: string;
  trackedPaths?: readonly string[];
  funnelStages?: readonly string[];
  currentPath?: string;
  userEmail?: string | null;
  onSignOut?: () => void;
  /** Optional custom header provider (e.g. Bearer token). Omit for cookie auth. */
  getAuthHeaders?: () => Promise<Record<string, string>> | Record<string, string>;
  /** Allow entering a static API key in sessionStorage when not signed in via cookies. */
  allowApiKeyUnlock?: boolean;
  /** Override authentication gate (defaults to true when userEmail is present or allowApiKeyUnlock is false). */
  authenticated?: boolean;
  /** Custom fallback rendered when `authenticated === false` and `allowApiKeyUnlock` is false. */
  unauthenticatedFallback?: React.ReactNode;
}

const API_KEY_STORAGE = "rk_internal_api_key_v1";

export function InternalAdminShell({
  children,
  title = "Internal Analytics",
  accentColor = "#5B34E6",
  apiBasePath = "/api/internal",
  replaysHref = "/internal/replays",
  heatmapsHref = "/internal/heatmaps",
  trackedPaths = ["/"],
  funnelStages = DEFAULT_FUNNEL_STAGES,
  currentPath,
  userEmail,
  onSignOut,
  getAuthHeaders,
  allowApiKeyUnlock = false,
  authenticated = true,
  unauthenticatedFallback,
}: InternalAdminShellProps) {
  const [detectedPath, setDetectedPath] = useState(currentPath ?? "");
  const [storedKey, setStoredKey] = useState<string>("");
  const [keyInput, setKeyInput] = useState<string>("");

  const getAuthHeadersRef = useRef(getAuthHeaders);
  getAuthHeadersRef.current = getAuthHeaders;

  const trackedPathsKey = trackedPaths.join("\0");
  const stableTrackedPaths = useMemo(
    () => [...trackedPaths],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trackedPathsKey]
  );

  const funnelStagesKey = funnelStages.join("\0");
  const stableFunnelStages = useMemo(
    () => [...funnelStages],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [funnelStagesKey]
  );

  useEffect(() => {
    if (currentPath !== undefined) {
      setDetectedPath(currentPath);
      return;
    }
    if (typeof window === "undefined") return;
    const sync = () => setDetectedPath(window.location.pathname);
    sync();
    window.addEventListener("popstate", sync, { passive: true });
    return () => window.removeEventListener("popstate", sync);
  }, [currentPath]);

  useEffect(() => {
    if (!allowApiKeyUnlock || typeof window === "undefined") return;
    try {
      const saved = window.sessionStorage.getItem(API_KEY_STORAGE) || "";
      if (saved) setStoredKey(saved);
    } catch {
      // ignore
    }
  }, [allowApiKeyUnlock]);

  const isUnlocked = authenticated || (allowApiKeyUnlock && Boolean(storedKey));

  const stableGetAuthHeaders = useCallback(async () => {
    const fn = getAuthHeadersRef.current;
    const extra = fn ? await fn() : {};
    if (storedKey && !extra["x-api-key"] && !extra.Authorization) {
      return { ...extra, "x-api-key": storedKey };
    }
    return extra;
  }, [storedKey]);

  const contextValue = useMemo<InternalAdminContextValue>(
    () => ({
      apiBasePath: apiBasePath.replace(/\/+$/, ""),
      replaysHref,
      heatmapsHref,
      trackedPaths: stableTrackedPaths,
      funnelStages: stableFunnelStages,
      getAuthHeaders: stableGetAuthHeaders,
    }),
    [
      apiBasePath,
      heatmapsHref,
      replaysHref,
      stableFunnelStages,
      stableGetAuthHeaders,
      stableTrackedPaths,
    ]
  );

  const handleSaveKey = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    setStoredKey(trimmed);
    try {
      window.sessionStorage.setItem(API_KEY_STORAGE, trimmed);
    } catch {
      // ignore
    }
  };

  const handleClearKey = () => {
    setStoredKey("");
    setKeyInput("");
    try {
      window.sessionStorage.removeItem(API_KEY_STORAGE);
    } catch {
      // ignore
    }
  };

  const activePath = currentPath ?? detectedPath;

  return (
    <InternalAdminContext.Provider value={contextValue}>
      <style data-replay-kit-ui="1">{REPLAY_KIT_UI_CSS}</style>
      <div
        className="rk-root"
        style={
          {
            "--rk-accent": accentColor,
            "--rk-accent-hover": accentColor,
          } as React.CSSProperties
        }
      >
        <header className="rk-header">
          <div className="rk-header-left">
            <div className="rk-brand">
              <span className="rk-brand-icon">
                <ShieldIcon size={15} />
              </span>
              <span>{title}</span>
            </div>
            <nav className="rk-nav">
              <a
                href={replaysHref}
                className={`rk-nav-link${
                  activePath.startsWith(replaysHref) ? " rk-active" : ""
                }`}
              >
                <PlayCircleIcon size={15} />
                Session Replays
              </a>
              <a
                href={heatmapsHref}
                className={`rk-nav-link${
                  activePath.startsWith(heatmapsHref) ? " rk-active" : ""
                }`}
              >
                <FlameIcon size={15} />
                Heatmaps
              </a>
            </nav>
          </div>
          <div className="rk-header-right">
            {userEmail ? <span>{userEmail}</span> : null}
            {storedKey ? (
              <button
                type="button"
                className="rk-btn"
                onClick={handleClearKey}
              >
                Lock Key
              </button>
            ) : null}
            {onSignOut ? (
              <button type="button" className="rk-btn" onClick={onSignOut}>
                Sign out
              </button>
            ) : null}
          </div>
        </header>

        {!isUnlocked ? (
          unauthenticatedFallback ?? (
            <div className="rk-auth-gate">
              <form className="rk-auth-card" onSubmit={handleSaveKey}>
                <h1 style={{ margin: 0, fontSize: 18, color: "#fff" }}>
                  Internal access required
                </h1>
                <p style={{ margin: 0, fontSize: 13, color: "#94A3B8" }}>
                  Enter your internal API key to inspect anonymous session
                  replays and heatmaps.
                </p>
                <input
                  type="password"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="INTERNAL_REPLAYS_MCP_KEY"
                  className="rk-input"
                  autoComplete="off"
                />
                <button type="submit" className="rk-btn rk-btn-primary">
                  Unlock Dashboard
                </button>
              </form>
            </div>
          )
        ) : (
          <main className="rk-main">{children}</main>
        )}
      </div>
    </InternalAdminContext.Provider>
  );
}
