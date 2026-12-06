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
}

function hasAutomationGlobals(): boolean {
  if (typeof window !== "undefined") {
    for (const key of AUTOMATION_WINDOW_KEYS) {
      if (
        key in window &&
        (window as unknown as Record<string, unknown>)[key] !== undefined
      ) {
        return true;
      }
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
  if (navigator.webdriver === true) return true;
  if (CRAWLER_UA_PATTERN.test(navigator.userAgent || "")) return true;
  if (hasAutomatedUserAgentBrands()) return true;
  if (hasAutomationGlobals()) return true;
  return false;
}

export function isPrivacyOptedOut(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as unknown as { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true;
}

export function isDocumentVisibleForReplay(): boolean {
  if (typeof document === "undefined") return false;
  if ((document as unknown as { prerendering?: boolean }).prerendering === true) {
    return false;
  }
  return document.visibilityState === "visible";
}

export function hasDegenerateReplayViewport(): boolean {
  if (typeof window === "undefined") return true;
  if (
    window.innerWidth < MIN_TRACKED_VIEWPORT_PX ||
    window.innerHeight < MIN_TRACKED_VIEWPORT_PX
  ) {
    return true;
  }
  if (
    window.screen &&
    (window.screen.width < MIN_TRACKED_VIEWPORT_PX ||
      window.screen.height < MIN_TRACKED_VIEWPORT_PX)
  ) {
    return true;
  }
  return false;
}

export function hasSpatialPointerCoords(event: MouseEvent): boolean {
  return event.detail > 0 && !(event.clientX === 0 && event.clientY === 0);
}
