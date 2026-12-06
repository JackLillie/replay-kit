import { useEffect, useRef, useState } from "react";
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

function computeScrollPct(): number {
  if (typeof window === "undefined") return 0;
  const doc = document.documentElement;
  const maxScroll = Math.max(doc.scrollHeight - window.innerHeight, 0);
  if (maxScroll <= 0) return 100;
  return Math.max(
    0,
    Math.min(100, Math.round((window.scrollY / maxScroll) * 100))
  );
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

  const recorderRef = useRef<ReplayRecorderHandle | null>(null);
  const recorderLoadingRef = useRef(false);
  const stateRef = useRef<FunnelSessionState | null>(null);
  const pendingEventsRef = useRef<HeatmapEventItemInput[]>([]);
  const emittedCountRef = useRef(0);

  // Track popstate when pathname is not controlled externally
  useEffect(() => {
    if (props.pathname !== undefined || typeof window === "undefined") return;
    const sync = () => {
      setLocPath(window.location.pathname);
      setLocSearch(window.location.search);
    };
    window.addEventListener("popstate", sync);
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
    if (!enabled || typeof window === "undefined") return;

    const params = new URLSearchParams(window.location.search);
    if (params.has(HEATMAP_PREVIEW_PARAM)) return;
    if (isPrivacyOptedOut() || isAutomatedSessionBrowser()) return;

    // Enforce consent predicate; if withdrawn, immediately stop recorder & drop pending data
    const consented = consentCheck ? Boolean(consentCheck()) : true;
    if (!consented) {
      recorderRef.current?.stop(false);
      recorderRef.current = null;
      pendingEventsRef.current = [];
      stateRef.current = null;
      clearFunnelSession(storageKey);
      return;
    }

    const { locale, basePath } = stripLocalePrefix(pathname, locales);

    if (isExcludedPath(pathname, excludedPrefixes, locales)) {
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      return;
    }

    const fallbackStage = funnelStages[0] ?? "entry";
    const routeStage = inferStage
      ? inferStage(basePath, searchStr)
      : fallbackStage;
    const trackedPath = resolveTrackedPath(pathname);
    const clampedSampleRate = Number.isFinite(sampleRate)
      ? Math.max(0, Math.min(1, sampleRate))
      : 0.5;
    const origin = window.location.origin;
    const formatSafePath = (raw: string): string => {
      const cleaned = sanitizeReplayUrl(raw, allowedQueryParams, origin);
      return sanitizePath ? sanitizePath(cleaned) : cleaned;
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
        document.addEventListener("visibilitychange", onVis);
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

    stateRef.current = session;

    const pushEvent = (item: HeatmapEventItemInput) => {
      if (
        emittedCountRef.current >= SESSION_REPLAY_LIMITS.maxHeatmapEventsPerVisit
      ) {
        return;
      }
      emittedCountRef.current += 1;
      pendingEventsRef.current.push(item);
      if (pendingEventsRef.current.length >= 25) {
        flushHeatmap(false);
      }
    };

    const flushHeatmap = (preferBeacon: boolean) => {
      const s = stateRef.current;
      if (!s) return;
      if (consentCheck && !consentCheck()) return;
      const events = pendingEventsRef.current;
      pendingEventsRef.current = [];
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
        preferBeacon
      );
    };

    pushEvent({
      kind: "navigation",
      targetKey: formatSafePath(`${pathname}${searchStr}`),
    });

    if (terminalStages.includes(routeStage)) {
      pushEvent({ kind: "milestone", targetKey: routeStage });
      flushHeatmap(true);
      recorderRef.current?.stop(true);
      recorderRef.current = null;
      return;
    }

    const unsubMilestones = subscribeReplayMilestones((name, stage) => {
      const s = stateRef.current;
      if (!s) return;
      s.furthestStage = maxFunnelStage(s.furthestStage, stage, funnelStages);
      writeFunnelSession(s, storageKey);
      pushEvent({ kind: "milestone", targetKey: name });
      if (flushImmediateStages.includes(stage)) {
        flushHeatmap(true);
        recorderRef.current?.flushNow(true);
      }
      if (terminalStages.includes(stage)) {
        recorderRef.current?.stop(true);
        recorderRef.current = null;
      }
    });

    const isOnEntryHeatmapPage = trackedPath === session.entryPath;
    const recentClicks: Array<{ x: number; y: number; ts: number }> = [];

    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted) return;
      const s = stateRef.current;
      if (!s) return;
      const target = event.target instanceof Element ? event.target : null;

      // Never inspect DOM selectors or text inside blocked privacy zones
      if (isInsideBlockedElement(target, blockSelector)) {
        return;
      }

      const targetKey = buildElementTargetKey(target);
      const sectionKey = findSectionKey(target);
      const interactive = isInteractiveTarget(target);
      const cta = extractCtaLabel(target, ctaPattern);

      s.clicks += 1;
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
        const coords = computeClickCoords(event, target);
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
    const onScroll = () => {
      if (scrollRaf) return;
      scrollRaf = window.requestAnimationFrame(() => {
        scrollRaf = 0;
        const s = stateRef.current;
        if (!s) return;
        const pct = computeScrollPct();
        if (pct > s.maxScrollPct) s.maxScrollPct = pct;
      });
    };

    const sectionEntered = new Map<string, number>();
    let io: IntersectionObserver | null = null;
    if (isOnEntryHeatmapPage && typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver(
        (entries) => {
          const now = Date.now();
          for (const entry of entries) {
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
                  pushEvent({ kind: "section_view", sectionKey: key, dwellMs });
                }
              }
            }
          }
        },
        { threshold: 0.35 }
      );
      document
        .querySelectorAll("[data-section]")
        .forEach((el) => io?.observe(el));
    }

    document.addEventListener("click", onClick, true);
    window.addEventListener("scroll", onScroll, { passive: true });

    const heatmapInterval = window.setInterval(() => {
      flushHeatmap(false);
    }, SESSION_REPLAY_LIMITS.heatmapFlushIntervalMs);

    const flushVisibleSections = () => {
      const now = Date.now();
      for (const [key, entered] of sectionEntered.entries()) {
        const dwellMs = now - entered;
        if (dwellMs >= 400) {
          pushEvent({ kind: "section_view", sectionKey: key, dwellMs });
        }
      }
      sectionEntered.clear();
    };

    const onVisibilityOrHide = () => {
      if (document.visibilityState === "hidden") {
        flushVisibleSections();
        flushHeatmap(true);
        recorderRef.current?.flushNow(true);
      }
    };
    const onPageHide = () => {
      flushVisibleSections();
      flushHeatmap(true);
      recorderRef.current?.flushNow(true);
    };

    document.addEventListener("visibilitychange", onVisibilityOrHide);
    window.addEventListener("pagehide", onPageHide);

    let idleTimer: number | undefined;
    if (
      session.sampledForReplay &&
      !recorderRef.current &&
      !recorderLoadingRef.current
    ) {
      const bootRecorder = () => {
        if (recorderRef.current || recorderLoadingRef.current) return;
        if (consentCheck && !consentCheck()) return;
        const s = stateRef.current;
        if (!s || !s.sampledForReplay) return;
        recorderLoadingRef.current = true;
        void startReplayRecorder({
          apiBasePath,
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
      if (scrollRaf) window.cancelAnimationFrame(scrollRaf);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibilityOrHide);
      window.removeEventListener("pagehide", onPageHide);
      io?.disconnect();
      unsubMilestones();
      flushVisibleSections();
      flushHeatmap(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, pathname, searchStr, consentTick, visTick]);

  return null;
}
