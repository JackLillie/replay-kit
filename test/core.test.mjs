import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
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
      "https://app.example.com/signup?utm_source=ads&token=secret&email=a@b.com&tab=pro"
    ),
    "/signup?utm_source=ads&tab=pro"
  );
  assert.equal(
    sanitizeReplayUrl("screen:Profile/alice@example.com"),
    "screen:Profile/[email]"
  );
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
