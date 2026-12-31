import { DEFAULT_ALLOWED_QUERY_PARAMS } from "./constants";

// Match and restore the left boundary instead of using lookbehind (Safari <16.4).
// This still skips restarts inside long runs of dots or digits. Every match ends
// in a character excluded by its own left boundary, so global matches cannot
// need to reuse that character as the next prefix.
const EMAIL_RE =
  /(^|[^A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,10}[A-Za-z]{2,24}(?![A-Za-z0-9.-])/g;
const ENCODED_EMAIL_RE =
  /(^|[^A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}%40(?:[A-Za-z0-9-]{1,63}\.){1,10}[A-Za-z]{2,24}(?![A-Za-z0-9.-])/gi;
const AUTH_HEADER_RE = /\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{12,}/gi;
const JWT_RE =
  /(^|[^A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])/g;
const SECRET_TOKEN_RE =
  /\b(?:(?:sk|pk|rk|whsec|ghp|gho|ghs|ghu|ghr|xox[baprs]|AIza)[_-]?[A-Za-z0-9_-]{16,}|github_pat_[A-Za-z0-9_]{20,}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/g;
const SSN_RE = /(^|\D)\d{3}-\d{2}-\d{4}(?!\d)/g;
const CARD_CANDIDATE_RE = /(^|\D)\d(?:[ -]?\d){12,18}(?!\d)/g;
const PHONE_RE =
  /(^|\D)((?:\+?\d{1,3}[\s.-])?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4})(?!\d)/g;
const INTL_PHONE_RE = /(^|\D)(\+\d{1,3}[\s.-]\d{3,5}[\s.-]\d{4,6})(?!\d)/g;
const HAS_DIGIT_RE = /\d/;
const NON_DIGIT_RE = /\D/g;
const IPV4_LIKE_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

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

function redactPhone(match: string, prefix: string, number: string): string {
  if (IPV4_LIKE_RE.test(number)) return match;
  const digits = number.replace(NON_DIGIT_RE, "");
  return digits.length >= 10 && digits.length <= 15 ? prefix + "[phone]" : match;
}

/**
 * Scrub common PII and credential patterns from free-form text, labels,
 * selectors, and query parameter values. Uses strictly linear-time patterns
 * with fast-path pre-checks to avoid ReDoS and unnecessary regex scans.
 */
export function redactPiiText(input: string): string {
  if (typeof input !== "string" || !input) return input;
  let out = input;

  if (out.includes("@")) {
    out = out.replace(EMAIL_RE, "$1[email]");
  }
  if (out.includes("%40")) {
    out = out.replace(ENCODED_EMAIL_RE, "$1[email]");
  }
  if (out.length >= 18) {
    if (out.includes("eyJ")) {
      out = out.replace(JWT_RE, "$1[secret]");
    }
    out = out
      .replace(AUTH_HEADER_RE, "$1[redacted]")
      .replace(SECRET_TOKEN_RE, "[secret]");
  }

  if (out.length >= 10 && HAS_DIGIT_RE.test(out)) {
    if (out.includes("-")) {
      out = out.replace(SSN_RE, "$1[ssn]");
    }

    if (out.length >= 13) {
      out = out.replace(CARD_CANDIDATE_RE, (match, prefix: string) => {
        const digits = match.replace(NON_DIGIT_RE, "");
        if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) {
          return prefix + "[card]";
        }
        return match;
      });
    }

    out = out.replace(PHONE_RE, redactPhone);
    if (out.includes("+")) {
      out = out.replace(INTL_PHONE_RE, redactPhone);
    }
  }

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
  if (typeof rawUrl !== "string" || !rawUrl) return "/";
  const trimmed = rawUrl.trim();
  if (!trimmed) return "/";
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
