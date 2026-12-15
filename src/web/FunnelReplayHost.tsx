import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DEFAULT_ALLOWED_QUERY_PARAMS,
  DEFAULT_EXCLUDED_PREFIXES,
  DEFAULT_FUNNEL_STAGES,
  HEATMAP_PREVIEW_PARAM,
  SESSION_REPLAY_LIMITS,
  isExcludedPath,
  maxFunnelStage,
  sanitizeReplayUrl,
  stripLocalePrefix,
  viewportBucketForWidth,
  type HeatmapEventItemInput,
} from "../core";
import {
  hasDegenerateReplayViewport,
  hasSpatialPointerCoords,
  isAutomatedSessionBrowser,
  isDocumentVisibleForReplay,
  isPrivacyOptedOut,
} from "./botGuard";
import {
  DEFAULT_CTA_PATTERN,
  buildElementTargetKey,
  computeClickCoords,
  extractCtaLabel,
  findSectionKey,
  isInsideBlockedElement,
  isInteractiveTarget,
} from "./selector";
import {
  DEFAULT_STORAGE_KEY,
  clearFunnelSession,
  generateSessionId,
  readFunnelSession,
  subscribeReplayMilestones,
  writeFunnelSession,
  type FunnelSessionState,
} from "./session";
import { extractUtmTags, sendHeatmapBatch } from "./transport";
import {
  startReplayRecorder,
  type ReplayRecorderHandle,
} from "./recorder";

export interface FunnelReplayHostProps {
  /** Global enable flag (default true). */
  enabled?: boolean;
  /** Ingest API prefix (default "/api/replays"). */
  apiBasePath?: string;
  /** Fraction of eligible visits sampled for rrweb DOM capture (0..1, default 0.5). */
  sampleRate?: number;
  /** Build identifier attached to events (default "web"). */
  buildId?: string;
  /** sessionStorage key for funnel session state. */
  storageKey?: string;
  /** Current pathname (pass Next.js `usePathname()` or leave unset to read `window.location`). */
  pathname?: string;
  /** Current query string including optional `?`. */
  search?: string;
  /** Supported locale path prefixes to strip before resolving canonical paths. */
  locales?: readonly string[];
  /** Exact locale-stripped public routes for both tiers. Reject queries, fragments and unlisted routes. */
  capturePaths?: readonly string[];
  /** Path prefixes where capture stops immediately (default includes /internal, /admin, /api). */
  excludedPrefixes?: readonly string[];
  /** Resolve a pathname to its canonical tracked heatmap path, or null if not an entry path. */
  resolveTrackedPath: (pathname: string) => string | null;
  /** Infer a funnel stage from the normalized (locale-stripped) route and query string. */
  inferStage?: (basePath: string, search: string) => string;
  /** Ordered funnel stage names. */
  funnelStages?: readonly string[];
  /** Stages where DOM recording stops cleanly after flushing (e.g. ["paid"]). */
  terminalStages?: readonly string[];
  /** Stages that flush immediately before external navigation (e.g. ["checkout", "paid"]). */
  flushImmediateStages?: readonly string[];
  /** Consent predicate; capture is skipped (and stopped on withdrawal) when returning false. */
  consentCheck?: () => boolean;
  /** Optional window event fired whenever cookie/analytics consent changes. */
  consentChangeEvent?: string;
  /** CSS class blocked from rrweb snapshots (default "rr-block"). */
  blockClass?: string;
  /** CSS selector blocked from rrweb snapshots AND click target inspection. */
  blockSelector?: string;
  /** Mask all input values in rrweb snapshots (default true). */
  maskAllInputs?: boolean;
  /** Selector for text masking in rrweb. */
  maskTextSelector?: string;
  /** Regex matching CTA labels. */
  ctaPattern?: RegExp;
  /** Allowed query parameter keys preserved in URLs. */
  allowedQueryParams?: ReadonlySet<string>;
  /** Optional hook to scrub/anonymize sensitive path segments (e.g. stripping IDs from URLs). */
  sanitizePath?: (urlOrPath: string) => string;
}

const SCROLL_SAMPLE_INTERVAL_MS = 200;
const useBrowserLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** Entry-path resolution can group routes. Privacy decisions require exact paths instead. */
export function isCapturePathAllowed(
  location: Pick<Location, "pathname" | "search" | "hash">,
  paths: readonly string[],
  locales: readonly string[] = []
): boolean {
  const { pathname, search, hash } = location;
  if (search || hash || !pathname.startsWith("/") || /[?#]/.test(pathname)) return false;
  return paths.includes(stripLocalePrefix(pathname, locales).basePath);
}

function computeScrollPct(cachedDocHeight?: number, cachedInnerH?: number): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 0;
  try {
    const doc = document.documentElement;
    if (!doc) return 0;
    const innerH =
      cachedInnerH && cachedInnerH > 0 ? cachedInnerH : window.innerHeight || 0;
    const scrollH =
      cachedDocHeight && cachedDocHeight > 0
        ? cachedDocHeight
        : doc.scrollHeight || 0;
    const maxScroll = Math.max(scrollH - innerH, 0);
    if (maxScroll <= 0) return 100;
    return Math.max(
      0,
      Math.min(100, Math.round((window.scrollY / maxScroll) * 100))
    );
  } catch {
    return 0;
  }
}

/**
 * Route-isolated, consent-gated two-tier web capture host:
 *  - Tier 1: micro click / rage-click / dead-click / scroll / section-dwell heatmap tracker.
 *  - Tier 2: lazily loaded rrweb DOM capture for sampled visits, respecting `blockClass`,
 *    `blockSelector`, `maskAllInputs`, consent withdrawal, and excluded paths.
 */
export function FunnelReplayHost(props: FunnelReplayHostProps) {
  const {
    enabled = true,
    apiBasePath = "/api/replays",
    sampleRate = 0.5,
    buildId = "web",
    storageKey = DEFAULT_STORAGE_KEY,
    locales = [],
    capturePaths,
    excludedPrefixes = DEFAULT_EXCLUDED_PREFIXES,
    resolveTrackedPath,
    inferStage,
    funnelStages = DEFAULT_FUNNEL_STAGES,
    terminalStages = ["paid"],
    flushImmediateStages = ["checkout", "paid"],
    consentCheck,
    consentChangeEvent,
    blockClass = "rr-block",
    blockSelector = "[data-replay-block], .rr-block",
    maskAllInputs = true,
    maskTextSelector = "[data-replay-mask], [data-sentry-mask], .rr-mask",
    ctaPattern = DEFAULT_CTA_PATTERN,
    allowedQueryParams = DEFAULT_ALLOWED_QUERY_PARAMS,
    sanitizePath,
  } = props;

  const privateSelector = [blockSelector, maskTextSelector].filter(Boolean).join(", ");
  const [consentTick, setConsentTick] = useState(0);
  const [visTick, setVisTick] = useState(0);
  const [locPath, setLocPath] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.pathname : "/"
  );
  const [locSearch, setLocSearch] = useState<string>(() =>
    typeof window !== "undefined" ? window.location.search : ""
  );

  const pathname = props.pathname ?? locPath;
  const rawSearch = props.search ?? locSearch;
  const searchStr =
    rawSearch && !rawSearch.startsWith("?") ? `?${rawSearch}` : rawSearch;

  const mountedRef = useRef(true);
  const recorderRef = useRef<ReplayRecorderHandle | null>(null);
  const recorderLoadingRef = useRef(false);
  const recorderGenRef = useRef(0);
  const permissionGenRef = useRef(0);
  const stateRef = useRef<FunnelSessionState | null>(null);
  const pendingEventsRef = useRef<HeatmapEventItemInput[]>([]);
  const emittedCountRef = useRef(0);
  const emittedSessionIdRef = useRef<string | null>(null);

  // Interrupt DOM observation in the route commit, before mutation observers run.
  // The live location is also checked inside emit and before transport retries.
  const strictRouteAllowed = capturePaths === undefined ||
    isCapturePathAllowed({ pathname, search: searchStr, hash: "" }, capturePaths, locales);
  const policyKey = JSON.stringify([capturePaths, locales, excludedPrefixes, privateSelector]);
  useBrowserLayoutEffect(() => {
    if (typeof window === "undefined" || !capturePaths) return;
    const interrupt = () => {
      if (enabled && strictRouteAllowed && isCapturePathAllowed(window.location, capturePaths, locales) &&
          !isExcludedPath(window.location.pathname, excludedPrefixes, locales)) return;
      permissionGenRef.current += 1;
      recorderGenRef.current += 1;
      recorderRef.current?.stop(false);
      recorderRef.current = null;
      pendingEventsRef.current = [];
      stateRef.current = null;
      clearFunnelSession(storageKey);
    };
    const onLocation = () => {
      interrupt();
      setVisTick((tick) => tick + 1);
    };
    interrupt();
    window.addEventListener("hashchange", onLocation);
    window.addEventListener("popstate", onLocation);
    return () => {
      window.removeEventListener("hashchange", onLocation);
      window.removeEventListener("popstate", onLocation);
    };
  }, [enabled, pathname, searchStr, strictRouteAllowed, policyKey, storageKey]);

  // Stop any running rrweb recorder cleanly when the host unmounts.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      recorderGenRef.current += 1;
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      recorderLoadingRef.current = false;
    };
  }, []);

  // Track popstate when pathname is not controlled externally
  useEffect(() => {
    if (props.pathname !== undefined || typeof window === "undefined") return;
    const sync = () => {
      setLocPath(window.location.pathname);
      setLocSearch(window.location.search);
    };
    window.addEventListener("popstate", sync, { passive: true });
    return () => window.removeEventListener("popstate", sync);
  }, [props.pathname]);

  // Listen for consent changes (grant or withdrawal)
  useEffect(() => {
    if (!consentChangeEvent || typeof window === "undefined") return;
    const onConsent = () => setConsentTick((n) => n + 1);
    window.addEventListener(consentChangeEvent, onConsent);
    return () => window.removeEventListener(consentChangeEvent, onConsent);
  }, [consentChangeEvent]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const safeCheckConsent = (): boolean => {
      try {
        if (capturePaths && (!strictRouteAllowed ||
            !isCapturePathAllowed(window.location, capturePaths, locales) ||
            isExcludedPath(window.location.pathname, excludedPrefixes, locales))) return false;
        return !consentCheck || Boolean(consentCheck());
      } catch {
        return false;
      }
    };

    // Enforce consent predicate; if withdrawn, immediately stop recorder & drop pending data
    if (!enabled || !safeCheckConsent() || isPrivacyOptedOut()) {
      recorderGenRef.current += 1;
      permissionGenRef.current += 1;
      recorderRef.current?.stop(false);
      recorderRef.current = null;
      pendingEventsRef.current = [];
      stateRef.current = null;
      emittedCountRef.current = 0;
      emittedSessionIdRef.current = null;
      clearFunnelSession(storageKey);
      return;
    }

    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has(HEATMAP_PREVIEW_PARAM)) return;
    } catch {
      // Ignore malformed location search
    }
    if (isAutomatedSessionBrowser()) return;

    const { locale, basePath } = stripLocalePrefix(pathname, locales);

    if (isExcludedPath(pathname, excludedPrefixes, locales)) {
      recorderGenRef.current += 1;
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      return;
    }

    const fallbackStage = funnelStages[0] ?? "entry";
    let routeStage = fallbackStage;
    if (inferStage) {
      try {
        routeStage = inferStage(basePath, searchStr) || fallbackStage;
      } catch {
        routeStage = fallbackStage;
      }
    }
    let trackedPath: string | null = null;
    try {
      trackedPath = resolveTrackedPath(pathname);
    } catch {
      trackedPath = null;
    }
    const clampedSampleRate = Number.isFinite(sampleRate)
      ? Math.max(0, Math.min(1, sampleRate))
      : 0.5;
    const origin = window.location.origin;
    const formatSafePath = (raw: string): string => {
      const cleaned = sanitizeReplayUrl(raw, allowedQueryParams, origin);
      if (!sanitizePath) return cleaned;
      try {
        return sanitizePath(cleaned);
      } catch {
        return "/";
      }
    };

    let session = readFunnelSession(storageKey);
    const expired =
      session &&
      Date.now() - session.startedAtMs >
        SESSION_REPLAY_LIMITS.maxSessionDurationMs;
    if (expired) {
      clearFunnelSession(storageKey);
      session = null;
    }

    if (!session) {
      if (!trackedPath) return;
      if (!isDocumentVisibleForReplay()) {
        const onVis = () => {
          if (isDocumentVisibleForReplay()) {
            document.removeEventListener("visibilitychange", onVis);
            setVisTick((n) => n + 1);
          }
        };
        document.addEventListener("visibilitychange", onVis, { passive: true });
        return () => document.removeEventListener("visibilitychange", onVis);
      }
      if (hasDegenerateReplayViewport()) return;

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      session = {
        sessionId: generateSessionId(),
        entryPath: trackedPath,
        locale,
        buildId,
        deviceType: viewportBucketForWidth(vw),
        viewportW: vw,
        viewportH: vh,
        utm: extractUtmTags(window.location.search),
        startedAtMs: Date.now(),
        sampledForReplay: Math.random() < clampedSampleRate,
        seq: 0,
        sentBytes: 0,
        maxScrollPct: computeScrollPct(),
        clicks: 0,
        rageClicks: 0,
        deadClicks: 0,
        ctaClicked: false,
        ctaLabel: null,
        furthestStage: routeStage,
        lastPath: formatSafePath(`${pathname}${searchStr}`),
      };
      writeFunnelSession(session, storageKey);
    } else {
      session.furthestStage = maxFunnelStage(
        session.furthestStage,
        routeStage,
        funnelStages
      );
      session.lastPath = formatSafePath(`${pathname}${searchStr}`);
      writeFunnelSession(session, storageKey);
    }

    if (emittedSessionIdRef.current !== session.sessionId) {
      emittedSessionIdRef.current = session.sessionId;
      emittedCountRef.current = 0;
      pendingEventsRef.current = [];
    }

    stateRef.current = session;
    let metricsDirty = true;

    // Cache layout metrics to eliminate forced reflows during scroll & clicks.
    let cachedDocWidth = 0;
    let cachedDocHeight = 0;
    let cachedInnerH = 0;
    const refreshLayoutMetrics = () => {
      try {
        const doc = document.documentElement;
        cachedInnerH = window.innerHeight || 0;
        cachedDocWidth = Math.max(window.innerWidth || 0, doc?.scrollWidth || 0);
        cachedDocHeight = doc?.scrollHeight || 0;
      } catch {
        // Ignore restricted DOM
      }
    };
    refreshLayoutMetrics();

    const pushEvent = (item: HeatmapEventItemInput) => {
      if (!deliveryAllowed()) return;
      if (
        emittedCountRef.current >= SESSION_REPLAY_LIMITS.maxHeatmapEventsPerVisit
      ) {
        return;
      }
      emittedCountRef.current += 1;
      metricsDirty = true;
      const startedAtMs = stateRef.current?.startedAtMs;
      const tMs =
        typeof startedAtMs === "number"
          ? Math.min(
              SESSION_REPLAY_LIMITS.maxSessionDurationMs,
              Math.max(0, Date.now() - startedAtMs)
            )
          : undefined;
      pendingEventsRef.current.push(tMs === undefined ? item : { ...item, tMs });
      if (pendingEventsRef.current.length >= 25) {
        flushHeatmap(false);
      }
    };

    const deliveryGeneration = permissionGenRef.current;
    const deliveryAllowed = () =>
      deliveryGeneration === permissionGenRef.current && safeCheckConsent() && !isPrivacyOptedOut();
    const flushHeatmap = (preferBeacon: boolean) => {
      const s = stateRef.current;
      if (!s || !deliveryAllowed()) return;
      const events = pendingEventsRef.current;
      if (events.length === 0 && !metricsDirty) return;
      pendingEventsRef.current = [];
      metricsDirty = false;
      const durationMs = Math.min(
        SESSION_REPLAY_LIMITS.maxSessionDurationMs,
        Math.max(0, Date.now() - s.startedAtMs)
      );
      writeFunnelSession(s, storageKey);
      sendHeatmapBatch(
        apiBasePath,
        {
          sessionId: s.sessionId,
          path: s.entryPath,
          platform: "web",
          locale: s.locale,
          buildId: s.buildId,
          utmSource: s.utm.utmSource,
          utmMedium: s.utm.utmMedium,
          utmCampaign: s.utm.utmCampaign,
          utmContent: s.utm.utmContent,
          utmTerm: s.utm.utmTerm,
          deviceType: s.deviceType,
          viewportW: s.viewportW,
          viewportH: s.viewportH,
          durationMs,
          maxScrollPct: s.maxScrollPct,
          clickCount: s.clicks,
          rageClickCount: s.rageClicks,
          deadClickCount: s.deadClicks,
          ctaClicked: s.ctaClicked,
          ctaLabel: s.ctaLabel,
          furthestStage: s.furthestStage,
          lastPath: s.lastPath,
          events,
        },
        preferBeacon,
        deliveryAllowed
      );
    };

    pushEvent({
      kind: "navigation",
      targetKey: formatSafePath(`${pathname}${searchStr}`),
    });

    if (terminalStages.includes(routeStage)) {
      pushEvent({ kind: "milestone", targetKey: routeStage });
      flushHeatmap(true);
      recorderGenRef.current += 1;
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      return;
    }

    const unsubMilestones = subscribeReplayMilestones((name, stage) => {
      if (!deliveryAllowed()) return;
      const s = stateRef.current;
      if (!s) return;
      s.furthestStage = maxFunnelStage(s.furthestStage, stage, funnelStages);
      metricsDirty = true;
      writeFunnelSession(s, storageKey);
      pushEvent({ kind: "milestone", targetKey: name });
      if (flushImmediateStages.includes(stage)) {
        flushHeatmap(true);
        recorderRef.current?.flushNow(true);
      }
      if (terminalStages.includes(stage)) {
        recorderGenRef.current += 1;
        recorderRef.current?.stop(true);
        recorderRef.current = null;
      }
    });

    const isOnEntryHeatmapPage = trackedPath === session.entryPath;
    const recentClicks: Array<{ x: number; y: number; ts: number }> = [];
    let forwardedLabelClick: { control: Element; ts: number } | null = null;

    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted || !deliveryAllowed()) return;
      const s = stateRef.current;
      if (!s) return;
      const target =
        typeof Element !== "undefined" && event.target instanceof Element
          ? event.target
          : null;

      // Never inspect DOM selectors or text inside blocked privacy zones
      if (isInsideBlockedElement(target, privateSelector)) {
        return;
      }

      // Clicking a <label> makes the browser fire a second click on its control.
      // That is one click by the visitor, so count it once.
      if (target) {
        const nowMs = Date.now();
        if (
          forwardedLabelClick &&
          forwardedLabelClick.control === target &&
          nowMs - forwardedLabelClick.ts < 100
        ) {
          forwardedLabelClick = null;
          return;
        }
        const label =
          typeof target.closest === "function"
            ? (target.closest("label") as HTMLLabelElement | null)
            : null;
        const control = label?.control ?? null;
        forwardedLabelClick =
          control && control !== target ? { control, ts: nowMs } : null;
      }

      const targetKey = buildElementTargetKey(target);
      const sectionKey = findSectionKey(target);
      const interactive = isInteractiveTarget(target);
      const cta = extractCtaLabel(target, ctaPattern);

      s.clicks += 1;
      metricsDirty = true;
      if (cta) {
        s.ctaClicked = true;
        if (!s.ctaLabel) s.ctaLabel = cta;
      }

      let kind: "click" | "rage_click" | "dead_click" = "click";
      const hasCoords = hasSpatialPointerCoords(event);
      if (hasCoords) {
        const now = Date.now();
        recentClicks.push({ x: event.clientX, y: event.clientY, ts: now });
        while (
          recentClicks.length > 0 &&
          now - recentClicks[0].ts > SESSION_REPLAY_LIMITS.rageClickWindowMs
        ) {
          recentClicks.shift();
        }
        const nearby = recentClicks.filter(
          (c) =>
            Math.hypot(c.x - event.clientX, c.y - event.clientY) <=
            SESSION_REPLAY_LIMITS.rageClickRadiusPx
        );
        if (nearby.length >= SESSION_REPLAY_LIMITS.rageClickCount) {
          kind = "rage_click";
          s.rageClicks += 1;
          recentClicks.length = 0;
        } else if (!interactive) {
          kind = "dead_click";
          s.deadClicks += 1;
        }
      } else if (!interactive) {
        kind = "dead_click";
        s.deadClicks += 1;
      }

      if (isOnEntryHeatmapPage && hasCoords) {
        const coords = computeClickCoords(event, target, cachedDocWidth);
        pushEvent({
          kind,
          targetKey,
          sectionKey,
          ...coords,
        });
      } else if (kind === "rage_click" || cta) {
        pushEvent({
          kind: kind === "rage_click" ? "rage_click" : "milestone",
          targetKey: cta ? `cta:${cta}` : targetKey,
          sectionKey,
        });
      }
    };

    let scrollRaf = 0;
    let scrollThrottleTimer: number | undefined;
    let lastScrollSampleMs = 0;
    const sampleScroll = () => {
      const s = stateRef.current;
      if (!s) return;
      lastScrollSampleMs = Date.now();
      const pct = computeScrollPct(cachedDocHeight, cachedInnerH);
      if (pct > s.maxScrollPct) {
        s.maxScrollPct = pct;
        metricsDirty = true;
      }
    };
    const onScroll = () => {
      if (scrollRaf || scrollThrottleTimer !== undefined) return;
      const elapsed = Date.now() - lastScrollSampleMs;
      if (elapsed >= SCROLL_SAMPLE_INTERVAL_MS) {
        scrollRaf = window.requestAnimationFrame(() => {
          scrollRaf = 0;
          sampleScroll();
        });
      } else {
        scrollThrottleTimer = window.setTimeout(() => {
          scrollThrottleTimer = undefined;
          scrollRaf = window.requestAnimationFrame(() => {
            scrollRaf = 0;
            sampleScroll();
          });
        }, SCROLL_SAMPLE_INTERVAL_MS - elapsed);
      }
    };

    let resizeRaf = 0;
    const onResize = () => {
      if (resizeRaf) return;
      resizeRaf = window.requestAnimationFrame(() => {
        resizeRaf = 0;
        refreshLayoutMetrics();
      });
    };

    const sectionEntered = new Map<string, number>();
    let io: IntersectionObserver | null = null;
    if (isOnEntryHeatmapPage && typeof IntersectionObserver !== "undefined") {
      try {
        io = new IntersectionObserver(
          (entries) => {
            const now = Date.now();
            for (const entry of entries) {
              if (isInsideBlockedElement(entry.target, privateSelector)) continue;
              const key = entry.target.getAttribute("data-section")?.trim();
              if (!key) continue;
              if (entry.isIntersecting) {
                if (!sectionEntered.has(key)) sectionEntered.set(key, now);
              } else {
                const entered = sectionEntered.get(key);
                if (entered !== undefined) {
                  sectionEntered.delete(key);
                  const dwellMs = now - entered;
                  if (dwellMs >= 400) {
                    pushEvent({
                      kind: "section_view",
                      sectionKey: key.slice(0, 80),
                      dwellMs,
                    });
                  }
                }
              }
            }
          },
          { threshold: 0.35 }
        );
        document.querySelectorAll("[data-section]").forEach((el) => {
          if (!isInsideBlockedElement(el, privateSelector)) {
            io?.observe(el);
          }
        });
      } catch {
        io = null;
      }
    }

    document.addEventListener("click", onClick, { capture: true, passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });

    const heatmapInterval = window.setInterval(() => {
      flushHeatmap(false);
    }, SESSION_REPLAY_LIMITS.heatmapFlushIntervalMs);

    const flushVisibleSections = () => {
      const now = Date.now();
      for (const [key, entered] of sectionEntered.entries()) {
        const dwellMs = now - entered;
        if (dwellMs >= 400) {
          pushEvent({
            kind: "section_view",
            sectionKey: key.slice(0, 80),
            dwellMs,
          });
        }
      }
      sectionEntered.clear();
    };

    const onVisibilityOrHide = () => {
      if (document.visibilityState === "hidden") {
        sampleScroll();
        flushVisibleSections();
        flushHeatmap(true);
        recorderRef.current?.flushNow(true);
      }
    };
    const onPageHide = () => {
      sampleScroll();
      flushVisibleSections();
      flushHeatmap(true);
      recorderRef.current?.flushNow(true);
    };

    document.addEventListener("visibilitychange", onVisibilityOrHide, {
      passive: true,
    });
    window.addEventListener("pagehide", onPageHide, { passive: true });

    let idleTimer: number | undefined;
    const bootGen = recorderGenRef.current;
    if (
      session.sampledForReplay &&
      !recorderRef.current &&
      !recorderLoadingRef.current
    ) {
      const bootRecorder = () => {
        if (
          !mountedRef.current ||
          bootGen !== recorderGenRef.current ||
          recorderRef.current ||
          recorderLoadingRef.current
        ) {
          return;
        }
        if (!safeCheckConsent()) return;
        const s = stateRef.current;
        if (!s || !s.sampledForReplay) return;
        recorderLoadingRef.current = true;
        void startReplayRecorder({
          apiBasePath,
          consentCheck: deliveryAllowed,
          sessionId: s.sessionId,
          path: s.entryPath,
          locale: s.locale,
          buildId: s.buildId,
          deviceType: s.deviceType,
          viewportW: s.viewportW,
          viewportH: s.viewportH,
          utm: s.utm,
          initialSeq: s.seq,
          initialSentBytes: s.sentBytes,
          sessionStartedAtMs: s.startedAtMs,
          blockClass,
          blockSelector,
          maskAllInputs,
          maskTextSelector,
          sanitizeEventUrl: (href: string) => {
            try {
              const u = new URL(href, origin);
              return `${u.origin}${formatSafePath(`${u.pathname}${u.search}`)}`;
            } catch {
              return formatSafePath(href);
            }
          },
          getMetrics: () => {
            const cur = stateRef.current ?? s;
            return {
              durationMs: Math.min(
                SESSION_REPLAY_LIMITS.maxSessionDurationMs,
                Math.max(0, Date.now() - cur.startedAtMs)
              ),
              maxScrollPct: cur.maxScrollPct,
              clicks: cur.clicks,
              rageClicks: cur.rageClicks,
              deadClicks: cur.deadClicks,
              ctaClicked: cur.ctaClicked,
              ctaLabel: cur.ctaLabel,
              furthestStage: cur.furthestStage,
              lastPath: cur.lastPath,
            };
          },
          onProgress: ({ seq, sentBytes }) => {
            if (stateRef.current) {
              stateRef.current.seq = seq;
              stateRef.current.sentBytes = sentBytes;
              writeFunnelSession(stateRef.current, storageKey);
            }
          },
        })
          .then((handle) => {
            // Prevent zombie recorder if unmounted, consent revoked, or excluded route entered while importing.
            if (
              !mountedRef.current ||
              bootGen !== recorderGenRef.current ||
              !safeCheckConsent()
            ) {
              handle.stop(false);
              return;
            }
            recorderRef.current = handle;
          })
          .catch(() => {})
          .finally(() => {
            recorderLoadingRef.current = false;
          });
      };

      idleTimer = window.setTimeout(bootRecorder, 1200);
    } else if (recorderRef.current) {
      recorderRef.current.takeFullSnapshot();
    }

    return () => {
      if (idleTimer !== undefined) window.clearTimeout(idleTimer);
      window.clearInterval(heatmapInterval);
      if (scrollThrottleTimer !== undefined) {
        window.clearTimeout(scrollThrottleTimer);
      }
      if (scrollRaf) window.cancelAnimationFrame(scrollRaf);
      if (resizeRaf) window.cancelAnimationFrame(resizeRaf);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibilityOrHide);
      window.removeEventListener("pagehide", onPageHide);
      io?.disconnect();
      unsubMilestones();
      flushVisibleSections();
      flushHeatmap(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pathname, searchStr, consentTick, visTick, policyKey, storageKey]);

  return null;
}
