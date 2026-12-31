import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import {
  createPathResolver,
  detectInAppBrowser,
  isAutomationUserAgent,
  isExcludedPath,
  isSyntheticClickBatch,
  maxFunnelStage,
  parseCountryCode,
  redactPiiText,
  sanitizeReplayUrl,
  stripLocalePrefix,
  validateRrwebEventArray,
  viewportBucketForWidth,
  heatmapBatchSchema,
  replayListQuerySchema,
} from "../dist/core.mjs";

const require = createRequire(import.meta.url);
const coreCjs = require("../dist/core.cjs");

test("core ESM and CJS exports match and normalize paths/locales", () => {
  assert.equal(typeof coreCjs.redactPiiText, "function");
  assert.deepEqual(stripLocalePrefix("/fr/pricing", ["en", "fr", "pt-BR"]), {
    locale: "fr",
    basePath: "/pricing",
  });
  assert.deepEqual(stripLocalePrefix("/pt-br/store", ["en", "pt-BR"]), {
    locale: "pt-BR",
    basePath: "/store",
  });
  assert.deepEqual(stripLocalePrefix("screen:Paywall", ["en", "fr"]), {
    locale: "en",
    basePath: "screen:Paywall",
  });

  const resolve = createPathResolver({
    trackedPaths: ["/", "/store", "/signup"],
    prefixMap: { "/lp/": "/lp", "/items/": "/items" },
    exactMap: { "/pricing": "/store" },
    locales: ["en", "de", "fr"],
  });
  assert.equal(resolve("/"), "/");
  assert.equal(resolve("/de/store"), "/store");
  assert.equal(resolve("/fr/pricing"), "/store");
  assert.equal(resolve("/lp/spring-sale"), "/lp");
  assert.equal(resolve("/items/abc"), "/items");
  assert.equal(resolve("/internal/replays"), null);
  assert.equal(resolve("/admin/users"), null);
  assert.equal(resolve("/unknown"), null);
  assert.equal(isExcludedPath("/de/admin/panel", undefined, ["de"]), true);
});

test("funnel stage ranking advances monotonically", () => {
  const stages = ["entry", "browse", "signup", "store", "checkout", "paid"];
  assert.equal(maxFunnelStage("entry", "store", stages), "store");
  assert.equal(maxFunnelStage("checkout", "browse", stages), "checkout");
  assert.equal(maxFunnelStage("paid", "checkout", stages), "paid");
  assert.equal(viewportBucketForWidth(390), "mobile");
  assert.equal(viewportBucketForWidth(820), "tablet");
  assert.equal(viewportBucketForWidth(1440), "desktop");
});

test("redactPiiText and sanitizeReplayUrl scrub sensitive patterns", () => {
  const raw =
    "Contact alice@example.com or 555-234-5678, SSN 123-45-6789, Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456, token sk_live_1234567890abcdef1234, card 4111-1111-1111-1111, kept text!";
  const clean = redactPiiText(raw);
  assert.ok(!clean.includes("alice@example.com"));
  assert.ok(!clean.includes("555-234-5678"));
  assert.ok(!clean.includes("123-45-6789"));
  assert.ok(!clean.includes("eyJhbGciOiJIUzI1NiJ9"));
  assert.ok(!clean.includes("sk_live_1234567890abcdef1234"));
  assert.ok(!clean.includes("4111-1111-1111-1111"));
  assert.ok(clean.includes("[email]"));
  assert.ok(clean.includes("[card]"));
  assert.ok(clean.includes("kept text!"));

  assert.equal(
    sanitizeReplayUrl(
      "https://app.example.com/signup?utm_source=ads&token=secret&email=a@b.com&tab=pro&source=photo%3A1234&ref=userID"
    ),
    "/signup?utm_source=ads&tab=pro"
  );
  assert.equal(
    sanitizeReplayUrl("screen:Profile/alice@example.com"),
    "screen:Profile/[email]"
  );
});

test("published recorder and core bundles do not require RegExp lookbehind", () => {
  for (const entry of ["web", "core"]) {
    for (const ext of ["mjs", "cjs"]) {
      const url = new URL(`../dist/${entry}.${ext}`, import.meta.url);
      assert.doesNotMatch(readFileSync(url, "utf8"), /\(\?<[=!]/);
    }
  }
});

test("PII replacements preserve boundaries and skip invalid candidates", () => {
  for (const [value, mask] of [
    ["a@b.co", "[email]"],
    ["a%40b.co", "[email]"],
    ["eyJabcdefgh.eyJabcdefgh.abcdefgh", "[secret]"],
    ["123-45-6789", "[ssn]"],
    ["4111 1111 1111 1111", "[card]"],
    ["(555)234-5678", "[phone]"],
    ["+44 7911 123456", "[phone]"],
    ["192.168.100.200", "192.168.100.200"],
    ["4111111111111112", "4111111111111112"],
  ]) {
    for (const sep of [",", "\n", "😀", "$", "\0"]) {
      assert.equal(redactPiiText(value + sep + value), mask + sep + mask);
    }
  }
  for (const value of [
    "x".repeat(65) + "@b.co", "x".repeat(65) + "%40b.co",
    "_eyJabcdefgh.eyJabcdefgh.abcdefgh", "0123-45-6789",
  ]) {
    assert.equal(redactPiiText(value), value);
  }
});

test("bot, in-app browser, synthetic click burst, and schema guards", () => {
  assert.equal(isAutomationUserAgent("Mozilla/5.0 HeadlessChrome/125.0"), true);
  assert.equal(isAutomationUserAgent("curl/8.7.1"), true);
  assert.equal(
    isAutomationUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15"
    ),
    false
  );
  assert.equal(detectInAppBrowser("Mozilla/5.0 Instagram 340.0"), "instagram");
  assert.equal(detectInAppBrowser("Mozilla/5.0 TikTok 35.1"), "tiktok");
  assert.equal(parseCountryCode("gb"), "GB");
  assert.equal(parseCountryCode("T1"), null);

  assert.equal(
    isSyntheticClickBatch([
      { kind: "click", pageXRatio: 0, pageY: 0 },
      { kind: "click", pageXRatio: 0, pageY: 0 },
      { kind: "click", pageXRatio: 0, pageY: 0 },
    ]),
    true
  );
  assert.equal(
    isSyntheticClickBatch([
      { kind: "click", pageXRatio: 0.5, pageY: 200 },
      { kind: "click", pageXRatio: 0, pageY: 0 },
    ]),
    false
  );

  assert.equal(
    validateRrwebEventArray([{ type: 2, timestamp: 1700000000000 }]).ok,
    true
  );
  assert.equal(validateRrwebEventArray([]).ok, false);
  assert.equal(validateRrwebEventArray({ not: "array" }).ok, false);

  const q = replayListQuerySchema.parse({ rageOnly: "false", days: "14" });
  assert.equal(q.rageOnly, false);
  assert.equal(q.days, 14);

  const batch = heatmapBatchSchema.parse({
    sessionId: "sess_12345678",
    path: "screen:Home",
    platform: "ios",
    deviceType: "mobile",
    viewportW: 390,
    viewportH: 844,
    events: [{ kind: "tap", pageXRatio: 0.4, pageY: 500 }],
  });
  assert.equal(batch.platform, "ios");
});

test("redactPiiText resists ReDoS payloads and scrubs extended PII/credential formats", () => {
  // ReDoS stress: pathological dot-chains & digit-hyphen chains must run in linear time (<50ms)
  const dotAttack = "a.".repeat(25_000) + "@invalid";
  const dotNoAt = "a.".repeat(25_000);
  const cardAttack = "1-".repeat(25_000) + "!";
  const t0 = performance.now();
  assert.equal(redactPiiText(dotAttack), dotAttack);
  assert.equal(redactPiiText(dotNoAt), dotNoAt);
  assert.equal(redactPiiText(cardAttack), cardAttack);
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 150, `ReDoS check took too long: ${elapsedMs.toFixed(1)}ms`);

  // Extended secret & PII patterns
  const jwt =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
  const text = `jwt=${jwt} aws=AKIAIOSFODNN7EXAMPLE gh=github_pat_11ABCDEF1234567890abcdef basic=Basic dXNlcjpwYXNzd29yZDEyMw== phones: (555)234-5678 +44 7911 123456 +1 (555) 234-5678 keep ipv4=192.168.100.200 date=2026-12-14 ver=2.0.1`;
  const scrubbed = redactPiiText(text);
  assert.ok(!scrubbed.includes("eyJhbGci"));
  assert.ok(!scrubbed.includes("AKIAIOSFODNN7EXAMPLE"));
  assert.ok(!scrubbed.includes("github_pat_"));
  assert.ok(!scrubbed.includes("dXNlcjpwYXNzd29yZDEyMw=="));
  assert.ok(!scrubbed.includes("(555)234-5678"));
  assert.ok(!scrubbed.includes("7911 123456"));
  assert.ok(scrubbed.includes("192.168.100.200"));
  assert.ok(scrubbed.includes("2026-12-14"));
  assert.ok(scrubbed.includes("2.0.1"));

  // URL-encoded email in pathname
  assert.equal(
    sanitizeReplayUrl("https://example.com/profile/alice%40example.com?tab=info"),
    "/profile/[email]?tab=info"
  );
});

test("validateRrwebEventArray and schemas reject malformed/oversized inputs", () => {
  assert.equal(
    validateRrwebEventArray([
      { type: 2, timestamp: 1700000000000 },
      { type: "bad", timestamp: 1700000000001 },
    ]).ok,
    false
  );
  assert.equal(
    validateRrwebEventArray([{ type: 2, timestamp: Number.NaN }]).ok,
    false
  );
  const oversized = Array.from({ length: 20_001 }, (_, i) => ({
    type: 3,
    timestamp: i,
  }));
  const tooMany = validateRrwebEventArray(oversized);
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) assert.equal(tooMany.reason, "too_many_events");

  assert.equal(
    heatmapBatchSchema.safeParse({
      sessionId: "sess_12345678",
      path: "/bad\x7fpath",
      deviceType: "desktop",
      viewportW: 1200,
      viewportH: 800,
      events: [],
    }).success,
    false
  );
  assert.equal(
    heatmapBatchSchema.safeParse({
      sessionId: "sess_12345678",
      path: "/",
      deviceType: "desktop",
      viewportW: 1200,
      viewportH: 800,
      events: [{ kind: "click", relX: Number.NaN }],
    }).success,
    false
  );
  assert.equal(viewportBucketForWidth(Number.NaN), "mobile");
});

test("micro-benchmark: PII redaction and path resolution throughput", () => {
  const samples = [
    "Start free trial",
    '[data-track-id="hero-cta"]',
    "Contact alice@example.com for billing",
    "Order #48192 confirmed on 2026-12-14",
  ];
  const t0 = performance.now();
  for (let i = 0; i < 10_000; i++) {
    redactPiiText(samples[i & 3]);
  }
  const piiMs = performance.now() - t0;

  const resolve = createPathResolver({
    trackedPaths: ["/", "/pricing", "/signup", "/checkout"],
    prefixMap: { "/blog/": "/blog" },
    locales: ["en", "fr", "de", "es", "pt-BR"],
  });
  const paths = ["/fr/pricing", "/de/blog/hello", "/internal/replays", "/es/signup"];
  const t1 = performance.now();
  for (let i = 0; i < 20_000; i++) {
    resolve(paths[i & 3]);
  }
  const routeMs = performance.now() - t1;

  assert.ok(piiMs < 500, `10k redactPiiText calls took ${piiMs.toFixed(1)}ms`);
  assert.ok(routeMs < 300, `20k createPathResolver calls took ${routeMs.toFixed(1)}ms`);
});
