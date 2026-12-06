import {
  DEFAULT_EXCLUDED_PREFIXES,
  DEFAULT_FUNNEL_STAGES,
  type ViewportBucket,
} from "./constants";

export function normalizePathname(pathname: string): string {
  const clean = (pathname || "/").split("?")[0].split("#")[0] || "/";
  if (clean.startsWith("screen:")) return clean;
  const withSlash = clean.startsWith("/") ? clean : `/${clean}`;
  return withSlash.length > 1 && withSlash.endsWith("/")
    ? withSlash.slice(0, -1)
    : withSlash;
}

/**
 * Strip an optional leading locale path segment (e.g. `/es/pricing` -> `/pricing`,
 * `/pt-BR/store` -> `/store`). Matches case-insensitively against `locales`.
 */
export function stripLocalePrefix(
  pathname: string,
  locales: readonly string[] = []
): { locale: string; basePath: string } {
  const clean = normalizePathname(pathname);
  if (clean.startsWith("screen:")) {
    return { locale: "en", basePath: clean };
  }
  if (locales.length === 0) {
    return { locale: "en", basePath: clean };
  }
  const localeMap = new Map<string, string>();
  for (const loc of locales) {
    localeMap.set(loc.toLowerCase(), loc);
  }
  const parts = clean.split("/").filter(Boolean);
  const first = parts[0]?.toLowerCase();
  if (first && localeMap.has(first)) {
    const rest = parts.slice(1);
    return {
      locale: localeMap.get(first)!,
      basePath: rest.length ? `/${rest.join("/")}` : "/",
    };
  }
  return { locale: "en", basePath: clean };
}

export function isExcludedPath(
  pathname: string,
  excludedPrefixes: readonly string[] = DEFAULT_EXCLUDED_PREFIXES,
  locales: readonly string[] = []
): boolean {
  const { basePath } = stripLocalePrefix(pathname, locales);
  return excludedPrefixes.some(
    (prefix) => basePath === prefix || basePath.startsWith(`${prefix}/`)
  );
}

export interface PathResolverOptions {
  /** Exact canonical paths (after stripping optional locale prefix). */
  trackedPaths?: readonly string[];
  /** Map prefix -> canonical path, e.g. `{ "/blog/": "/blog" }`. */
  prefixMap?: Record<string, string>;
  /** Exact alias map -> canonical path. */
  exactMap?: Record<string, string>;
  /** Supported locale path prefixes to strip before resolving. */
  locales?: readonly string[];
  /** Excluded path prefixes that always resolve to `null`. */
  excludedPrefixes?: readonly string[];
}

export function createPathResolver(
  options: PathResolverOptions
): (pathname: string) => string | null {
  const trackedSet = new Set(
    (options.trackedPaths ?? []).map((p) => normalizePathname(p))
  );
  const exactMap = options.exactMap ?? {};
  const prefixEntries = Object.entries(options.prefixMap ?? {}).sort(
    (a, b) => b[0].length - a[0].length
  );
  const locales = options.locales ?? [];
  const excluded = options.excludedPrefixes ?? DEFAULT_EXCLUDED_PREFIXES;

  return (pathname: string): string | null => {
    if (isExcludedPath(pathname, excluded, locales)) return null;
    const { basePath } = stripLocalePrefix(pathname, locales);
    if (basePath.startsWith("screen:")) {
      if (trackedSet.size === 0 || trackedSet.has(basePath)) return basePath;
      return null;
    }
    if (exactMap[basePath]) return exactMap[basePath];
    if (trackedSet.has(basePath)) return basePath;
    for (const [prefix, canonical] of prefixEntries) {
      if (basePath.startsWith(prefix)) return canonical;
    }
    return null;
  };
}

export function stageRank(
  stage: string,
  stages: readonly string[] = DEFAULT_FUNNEL_STAGES
): number {
  const idx = stages.indexOf(stage);
  return idx >= 0 ? idx : 0;
}

export function maxFunnelStage(
  current: string,
  candidate: string,
  stages: readonly string[] = DEFAULT_FUNNEL_STAGES
): string {
  return stageRank(candidate, stages) > stageRank(current, stages)
    ? candidate
    : current;
}

export function viewportBucketForWidth(width: number): ViewportBucket {
  if (width < 768) return "mobile";
  if (width < 1100) return "tablet";
  return "desktop";
}
