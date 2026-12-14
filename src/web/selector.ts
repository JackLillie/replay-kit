import { redactPiiText } from "../core";

const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [tabindex]:not([tabindex="-1"]), video, audio';

export const DEFAULT_CTA_PATTERN =
  /start|try|trial|subscribe|upgrade|unlock|buy|gift|continue|create|generate|checkout|get started|see plans|sign up|join|chat now|watch/i;

const SENSITIVE_INPUT_TYPES = new Set(["password", "email", "tel", "hidden"]);
const SENSITIVE_FIELD_PATTERN =
  /pass|pwd|email|mail|phone|tel|card|cc|cvv|cvc|iban|ssn|secret|token|key|otp|code|address|zip|postal/i;
const SAFE_ID_PATTERN = /^[a-zA-Z_-][a-zA-Z0-9_-]*$/;
const MAX_SIBLING_WALK = 200;

function safeClosest(el: Element | null, selector: string): Element | null {
  if (!el || !selector || typeof el.closest !== "function") return null;
  try {
    return el.closest(selector);
  } catch {
    return null;
  }
}

function safeGetAttribute(el: Element | null, name: string): string | null {
  if (!el || typeof el.getAttribute !== "function") return null;
  try {
    const val = el.getAttribute(name);
    return typeof val === "string" ? val : null;
  } catch {
    return null;
  }
}

function escapeSelectorAttrValue(raw: string): string {
  return redactPiiText(raw)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .trim();
}

export function isInsideBlockedElement(
  el: Element | null,
  blockSelector: string
): boolean {
  return Boolean(safeClosest(el, blockSelector));
}

export function isSensitiveInputElement(el: HTMLElement | null): boolean {
  if (!el) return false;
  try {
    if (safeClosest(el, "[data-replay-mask], [data-sentry-mask], .rr-mask")) {
      return true;
    }
    if (
      typeof HTMLInputElement !== "undefined" &&
      el instanceof HTMLInputElement
    ) {
      if (
        typeof el.type === "string" &&
        SENSITIVE_INPUT_TYPES.has(el.type.toLowerCase())
      ) {
        return true;
      }
      if (el.dataset?.rrIsPassword === "true") return true;
    }
    const meta = [
      safeGetAttribute(el, "name"),
      safeGetAttribute(el, "id"),
      safeGetAttribute(el, "autocomplete"),
      safeGetAttribute(el, "placeholder"),
      safeGetAttribute(el, "aria-label"),
    ]
      .filter(Boolean)
      .join(" ");
    return SENSITIVE_FIELD_PATTERN.test(meta);
  } catch {
    return true;
  }
}

export function maskReplayInputValue(
  text: string,
  el: HTMLElement | null,
  maskAllInputs = true
): string {
  if (!text) return text;
  if (maskAllInputs || isSensitiveInputElement(el)) {
    return "*".repeat(Math.min(text.length, 12));
  }
  return redactPiiText(text);
}

export function findSectionKey(el: Element | null): string | null {
  if (!el) return null;
  try {
    const sec = safeClosest(el, "[data-section]");
    if (sec) {
      const val = safeGetAttribute(sec, "data-section")?.trim();
      if (val) return redactPiiText(val).slice(0, 80);
    }
    const semantic = safeClosest(
      el,
      "header, nav, main, footer, section[id], dialog, [role='dialog']"
    );
    if (semantic) {
      const id = safeGetAttribute(semantic, "id")?.trim();
      if (id) return redactPiiText(id).slice(0, 80);
      if (typeof semantic.tagName === "string" && semantic.tagName) {
        return semantic.tagName.toLowerCase();
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function buildElementTargetKey(el: Element | null): string {
  if (!el) return "page";
  try {
    const tracked = safeClosest(el, "[data-track-id]");
    if (tracked) {
      const tid = safeGetAttribute(tracked, "data-track-id")?.trim();
      if (tid) {
        const safeTid = escapeSelectorAttrValue(tid).slice(0, 80);
        if (safeTid) return `[data-track-id="${safeTid}"]`;
      }
    }
    const interactive = safeClosest(el, INTERACTIVE_SELECTOR) ?? el;
    const parts: string[] = [];
    const docBody = typeof document !== "undefined" ? document.body : null;
    const docRoot =
      typeof document !== "undefined" ? document.documentElement : null;
    let cur: Element | null = interactive;
    for (
      let depth = 0;
      cur && depth < 3 && cur !== docBody && cur !== docRoot;
      depth++
    ) {
      const rawTag = typeof cur.tagName === "string" ? cur.tagName : "";
      if (!rawTag) break;
      const tag = rawTag.toLowerCase();
      const id = safeGetAttribute(cur, "id")?.trim();
      const sec = safeGetAttribute(cur, "data-section")?.trim();
      if (sec) {
        const safeSec = escapeSelectorAttrValue(sec).slice(0, 60);
        if (safeSec) {
          parts.unshift(`[data-section="${safeSec}"]`);
          break;
        }
      }
      if (id && SAFE_ID_PATTERN.test(id)) {
        const safeId = redactPiiText(id).slice(0, 50);
        if (SAFE_ID_PATTERN.test(safeId)) {
          parts.unshift(`${tag}#${safeId}`);
          break;
        }
      }
      let nth = 1;
      let walked = 0;
      let sib = cur.previousElementSibling ?? null;
      while (sib && walked < MAX_SIBLING_WALK) {
        walked += 1;
        if (sib.tagName === cur.tagName) nth += 1;
        sib = sib.previousElementSibling ?? null;
      }
      parts.unshift(
        walked >= MAX_SIBLING_WALK ? tag : `${tag}:nth-of-type(${nth})`
      );
      cur = cur.parentElement ?? null;
    }
    return parts.join(" > ").slice(0, 220) || "page";
  } catch {
    return "page";
  }
}

export function isInteractiveTarget(el: Element | null): boolean {
  if (!el) return false;
  try {
    if (safeClosest(el, INTERACTIVE_SELECTOR)) return true;
    if (
      typeof (el as { hasAttribute?: unknown }).hasAttribute === "function" &&
      el.hasAttribute("onclick")
    ) {
      return true;
    }
    if (typeof HTMLElement !== "undefined" && el instanceof HTMLElement) {
      if (typeof el.onclick === "function" || el.isContentEditable) return true;
      if (
        typeof window !== "undefined" &&
        typeof window.getComputedStyle === "function"
      ) {
        const style = window.getComputedStyle(el);
        if (style?.cursor === "pointer") return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

export function extractCtaLabel(
  el: Element | null,
  ctaPattern: RegExp = DEFAULT_CTA_PATTERN
): string | null {
  if (!el) return null;
  try {
    const btn = safeClosest(el, 'a[href], button, [role="button"]');
    if (!btn) return null;
    const raw =
      safeGetAttribute(btn, "data-track-id") ||
      safeGetAttribute(btn, "aria-label") ||
      (typeof btn.textContent === "string"
        ? btn.textContent.replace(/\s+/g, " ").trim()
        : "");
    if (!raw) return null;
    const hasCtaAttr =
      typeof btn.hasAttribute === "function" &&
      btn.hasAttribute("data-track-cta");
    if (ctaPattern.global || ctaPattern.sticky) {
      ctaPattern.lastIndex = 0;
    }
    if (hasCtaAttr || ctaPattern.test(raw)) {
      return redactPiiText(raw).slice(0, 100);
    }
    return null;
  } catch {
    return null;
  }
}

export function computeClickCoords(
  event: MouseEvent,
  target: Element | null,
  cachedPageWidth?: number
) {
  try {
    const innerW =
      typeof window !== "undefined" && Number.isFinite(window.innerWidth)
        ? window.innerWidth
        : 1;
    const scrollW =
      cachedPageWidth && Number.isFinite(cachedPageWidth) && cachedPageWidth > 0
        ? cachedPageWidth
        : typeof document !== "undefined" && document.documentElement
          ? document.documentElement.scrollWidth || innerW
          : innerW;
    const pageW = Math.max(innerW, scrollW, 1);

    const rawPageX =
      typeof event.pageX === "number" && Number.isFinite(event.pageX)
        ? event.pageX
        : (Number.isFinite(event.clientX) ? event.clientX : 0) +
          (typeof window !== "undefined" && Number.isFinite(window.scrollX)
            ? window.scrollX
            : 0);
    const rawPageY =
      typeof event.pageY === "number" && Number.isFinite(event.pageY)
        ? event.pageY
        : (Number.isFinite(event.clientY) ? event.clientY : 0) +
          (typeof window !== "undefined" && Number.isFinite(window.scrollY)
            ? window.scrollY
            : 0);

    const pageXRatio = Math.max(0, Math.min(1, rawPageX / pageW));
    const pageY = Math.max(0, Math.min(100_000, Math.round(rawPageY)));

    const anchor =
      safeClosest(target, "[data-track-id], a[href], button, [role='button']") ??
      target;
    let relX: number | null = null;
    let relY: number | null = null;
    if (anchor && typeof anchor.getBoundingClientRect === "function") {
      const rect = anchor.getBoundingClientRect();
      if (
        rect &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width > 0 &&
        rect.height > 0 &&
        Number.isFinite(event.clientX) &&
        Number.isFinite(event.clientY)
      ) {
        relX = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left) / rect.width)
        );
        relY = Math.max(
          0,
          Math.min(1, (event.clientY - rect.top) / rect.height)
        );
      }
    }
    return { relX, relY, pageXRatio, pageY };
  } catch {
    return { relX: null, relY: null, pageXRatio: 0.5, pageY: 0 };
  }
}
