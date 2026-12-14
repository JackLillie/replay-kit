const AUTOMATION_BRAND_PATTERN =
  /headless|playwright|puppeteer|selenium|webdriver/i;
const CRAWLER_UA_PATTERN =
  /bot\b|crawler|spider|headless|playwright|puppeteer|selenium|webdriver|lighthouse|pagespeed|slurp|facebookexternalhit|whatsapp|discordbot|applebot|googlebot|gptbot|claudebot|bytespider/i;
const MIN_TRACKED_VIEWPORT_PX = 200;

const AUTOMATION_WINDOW_KEYS = [
  "__playwright__binding__",
  "__pwInitScripts",
  "__playwright",
  "_phantom",
  "callPhantom",
  "__nightmare",
  "Cypress",
  "__selenium_unwrapped",
  "__webdriver_evaluate",
  "__driver_evaluate",
  "__fxdriver_evaluate",
  "__webdriver_script_fn",
  "domAutomation",
  "domAutomationController",
] as const;

const CDC_DOCUMENT_KEY_PATTERN = /^\$(?:cdc|wdc)_/;

function hasAutomatedUserAgentBrands(): boolean {
  if (typeof navigator === "undefined") return false;
  try {
    const uaData = (
      navigator as unknown as {
        userAgentData?: { brands?: Array<{ brand?: string }> };
      }
    ).userAgentData;
    if (!uaData || !Array.isArray(uaData.brands)) return false;
    return uaData.brands.some(
      (entry) =>
        typeof entry?.brand === "string" &&
        AUTOMATION_BRAND_PATTERN.test(entry.brand)
    );
  } catch {
    return false;
  }
}

function hasAutomationGlobals(): boolean {
  if (typeof window !== "undefined") {
    try {
      const winRec = window as unknown as Record<string, unknown>;
      for (const key of AUTOMATION_WINDOW_KEYS) {
        if (key in window && winRec[key] !== undefined) {
          return true;
        }
      }
    } catch {
      // Ignore restricted window proxies
    }
  }
  if (typeof document !== "undefined") {
    try {
      for (const key of Object.keys(document)) {
        if (CDC_DOCUMENT_KEY_PATTERN.test(key)) return true;
      }
    } catch {
      // Ignore restricted proxies
    }
  }
  return false;
}

export function isAutomatedSessionBrowser(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return true;
  }
  try {
    if (navigator.webdriver === true) return true;
    const ua = typeof navigator.userAgent === "string" ? navigator.userAgent : "";
    if (CRAWLER_UA_PATTERN.test(ua.slice(0, 1024))) return true;
    if (hasAutomatedUserAgentBrands()) return true;
    if (hasAutomationGlobals()) return true;
  } catch {
    return true;
  }
  return false;
}

export function isPrivacyOptedOut(): boolean {
  if (typeof navigator === "undefined") return false;
  try {
    const nav = navigator as unknown as { globalPrivacyControl?: boolean };
    return nav.globalPrivacyControl === true;
  } catch {
    return false;
  }
}

export function isDocumentVisibleForReplay(): boolean {
  if (typeof document === "undefined") return false;
  try {
    if (
      (document as unknown as { prerendering?: boolean }).prerendering === true
    ) {
      return false;
    }
    return document.visibilityState === "visible";
  } catch {
    return false;
  }
}

export function hasDegenerateReplayViewport(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const iw = window.innerWidth;
    const ih = window.innerHeight;
    if (
      typeof iw !== "number" ||
      typeof ih !== "number" ||
      !Number.isFinite(iw) ||
      !Number.isFinite(ih) ||
      iw < MIN_TRACKED_VIEWPORT_PX ||
      ih < MIN_TRACKED_VIEWPORT_PX
    ) {
      return true;
    }
    const scr = window.screen;
    if (
      scr &&
      ((typeof scr.width === "number" &&
        Number.isFinite(scr.width) &&
        scr.width < MIN_TRACKED_VIEWPORT_PX) ||
        (typeof scr.height === "number" &&
          Number.isFinite(scr.height) &&
          scr.height < MIN_TRACKED_VIEWPORT_PX))
    ) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function hasSpatialPointerCoords(event: MouseEvent): boolean {
  if (!event) return false;
  try {
    return (
      typeof event.detail === "number" &&
      event.detail > 0 &&
      typeof event.clientX === "number" &&
      typeof event.clientY === "number" &&
      Number.isFinite(event.clientX) &&
      Number.isFinite(event.clientY) &&
      !(event.clientX === 0 && event.clientY === 0)
    );
  } catch {
    return false;
  }
}
