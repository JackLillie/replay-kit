import { DEFAULT_ALLOWED_QUERY_PARAMS } from "./constants";

const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi;
const SECRET_TOKEN_RE = /\b(?:sk|pk|rk|whsec|ghp|gho|xox[baprs]|AIza)[_-]?[A-Za-z0-9_-]{16,}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const PHONE_RE = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g;
const CARD_CANDIDATE_RE = /\b(?:\d[ -]*?){13,19}\b/g;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) return false;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

/**
 * Scrub common PII and credential patterns from free-form text, labels,
 * selectors, and query parameter values.
 */
export function redactPiiText(input: string): string {
  if (!input) return input;
  let out = input
    .replace(EMAIL_RE, "[email]")
    .replace(BEARER_RE, "$1[redacted]")
    .replace(SECRET_TOKEN_RE, "[secret]")
    .replace(SSN_RE, "[ssn]");

  out = out.replace(CARD_CANDIDATE_RE, (match) => {
    const digits = match.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
      return "[card]";
    }
    return match;
  });

  out = out.replace(PHONE_RE, (match) => {
    const digits = match.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 ? "[phone]" : match;
  });

  return out;
}

/**
 * Strip query parameters not on the explicit allowlist and redact PII from
 * any kept parameter values. Works for relative paths, full URLs, and mobile
 * `screen:*` identifiers.
 */
export function sanitizeReplayUrl(
  rawUrl: string,
  allowedQueryParams: ReadonlySet<string> = DEFAULT_ALLOWED_QUERY_PARAMS,
  fallbackOrigin = "https://example.invalid"
): string {
  if (!rawUrl) return "/";
  const trimmed = rawUrl.trim();
  if (trimmed.startsWith("screen:")) {
    return redactPiiText(trimmed).slice(0, 160);
  }
  try {
    const parsed = new URL(trimmed, fallbackOrigin);
    const kept = new URLSearchParams();
    for (const [key, val] of parsed.searchParams.entries()) {
      if (allowedQueryParams.has(key.toLowerCase())) {
        kept.set(key, redactPiiText(val).slice(0, 120));
      }
    }
    const qs = kept.toString();
    const safePath = redactPiiText(parsed.pathname);
    return `${safePath}${qs ? `?${qs}` : ""}`;
  } catch {
    return "/";
  }
}
