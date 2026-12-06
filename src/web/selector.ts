import { redactPiiText } from "../core";

const INTERACTIVE_SELECTOR =
  'a[href], button, input, select, textarea, summary, label, [role="button"], [role="link"], [role="tab"], [role="checkbox"], [role="radio"], [tabindex]:not([tabindex="-1"]), video, audio';

export const DEFAULT_CTA_PATTERN =
  /start|try|trial|subscribe|upgrade|unlock|buy|gift|continue|create|generate|checkout|get started|see plans|sign up|join|chat now|watch/i;

const SENSITIVE_INPUT_TYPES = new Set(["password", "email", "tel", "hidden"]);
const SENSITIVE_FIELD_PATTERN =
  /pass|pwd|email|mail|phone|tel|card|cc|cvv|cvc|iban|ssn|secret|token|key|otp|code|address|zip|postal/i;

export function isInsideBlockedElement(
  el: Element | null,
  blockSelector: string
): boolean {
  if (!el || !blockSelector) return false;
  try {
    return Boolean(el.closest(blockSelector));
  } catch {
    return false;
  }
}

export function isSensitiveInputElement(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.closest("[data-replay-mask], [data-sentry-mask], .rr-mask")) {
    return true;
  }
  if (typeof HTMLInputElement !== "undefined" && el instanceof HTMLInputElement) {
    if (SENSITIVE_INPUT_TYPES.has(el.type.toLowerCase())) return true;
    if (el.dataset.rrIsPassword === "true") return true;
  }
  const meta = [
    el.getAttribute("name"),
    el.getAttribute("id"),
    el.getAttribute("autocomplete"),
    el.getAttribute("placeholder"),
    el.getAttribute("aria-label"),
  ]
    .filter(Boolean)
    .join(" ");
  return SENSITIVE_FIELD_PATTERN.test(meta);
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
  const sec = el.closest("[data-section]");
  if (sec) {
    const val = sec.getAttribute("data-section")?.trim();
    if (val) return val.slice(0, 80);
  }
  const semantic = el.closest(
    "header, nav, main, footer, section[id], dialog, [role='dialog']"
  );
  if (semantic) {
    const id = semantic.getAttribute("id")?.trim();
    if (id) return id.slice(0, 80);
    return semantic.tagName.toLowerCase();
  }
  return null;
}

export function buildElementTargetKey(el: Element | null): string {
  if (!el) return "page";
  const tracked = el.closest("[data-track-id]");
  if (tracked) {
    const tid = tracked.getAttribute("data-track-id")?.trim();
    if (tid) return `[data-track-id="${tid.slice(0, 80)}"]`;
  }
  const interactive = el.closest(INTERACTIVE_SELECTOR) ?? el;
  const parts: string[] = [];
  let cur: Element | null = interactive;
  for (
    let depth = 0;
    cur && depth < 3 && cur !== document.body && cur !== document.documentElement;
    depth++
  ) {
    const tag = cur.tagName.toLowerCase();
    const id = cur.getAttribute("id")?.trim();
    const sec = cur.getAttribute("data-section")?.trim();
    if (sec) {
      parts.unshift(`[data-section="${sec.slice(0, 60)}"]`);
      break;
    }
    if (id && !/^\d|:/.test(id)) {
      parts.unshift(`${tag}#${id.slice(0, 50)}`);
      break;
    }
    let nth = 1;
    let sib = cur.previousElementSibling;
    while (sib) {
      if (sib.tagName === cur.tagName) nth += 1;
      sib = sib.previousElementSibling;
    }
    parts.unshift(`${tag}:nth-of-type(${nth})`);
    cur = cur.parentElement;
  }
  return parts.join(" > ").slice(0, 220) || "page";
}

export function isInteractiveTarget(el: Element | null): boolean {
  if (!el) return false;
  if (el.closest(INTERACTIVE_SELECTOR)) return true;
  if (typeof HTMLElement !== "undefined" && el instanceof HTMLElement) {
    const style = window.getComputedStyle(el);
    if (style.cursor === "pointer") return true;
  }
  return false;
}

export function extractCtaLabel(
  el: Element | null,
  ctaPattern: RegExp = DEFAULT_CTA_PATTERN
): string | null {
  if (!el) return null;
  const btn = el.closest('a[href], button, [role="button"]');
  if (!btn) return null;
  const raw =
    btn.getAttribute("data-track-id") ||
    btn.getAttribute("aria-label") ||
    (btn.textContent || "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  if (btn.hasAttribute("data-track-cta") || ctaPattern.test(raw)) {
    return redactPiiText(raw).slice(0, 100);
  }
  return null;
}

export function computeClickCoords(event: MouseEvent, target: Element | null) {
  const docEl = document.documentElement;
  const pageW = Math.max(window.innerWidth, docEl.scrollWidth, 1);
  const pageXRatio = Math.max(
    0,
    Math.min(1, (event.clientX + window.scrollX) / pageW)
  );
  const pageY = Math.max(0, Math.round(event.clientY + window.scrollY));

  const anchor =
    target?.closest("[data-track-id], a[href], button, [role='button']") ??
    target;
  let relX: number | null = null;
  let relY: number | null = null;
  if (anchor) {
    const rect = anchor.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      relX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      relY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
    }
  }
  return { relX, relY, pageXRatio, pageY };
}
