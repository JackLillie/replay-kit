import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildStageFilterOptions,
  eventLabel,
  eventLane,
  prettyTarget,
  readableOn,
  rulerMarks,
  formatDuration,
  formatRelativeAge,
  stageBadgeTone,
  InternalAdminShell,
  ReplayDashboard,
  HeatmapDashboard,
} from "../dist/ui.mjs";
import {
  FunnelReplayHost,
  MAX_BEACON_BYTES,
  buildElementTargetKey,
  clearFunnelSession,
  computeClickCoords,
  extractCtaLabel,
  extractUtmTags,
  findSectionKey,
  hasDegenerateReplayViewport,
  hasSpatialPointerCoords,
  isAutomatedSessionBrowser,
  isCapturePathAllowed,
  isDocumentVisibleForReplay,
  isInteractiveTarget,
  isPrivacyOptedOut,
  isTransportCircuitOpen,
  markReplayMilestone,
  maskReplayInputValue,
  readFunnelSession,
  resetTransportCircuitBreaker,
  sendHeatmapBatch,
  sendReplayChunk,
  subscribeReplayMilestones,
  writeFunnelSession,
} from "../dist/web.mjs";

test("web and ui entry bundles carry 'use client' directive and leak zero server/zod deps", () => {
  const distDir = path.resolve(import.meta.dirname, "../dist");
  for (const file of ["web.mjs", "web.cjs", "ui.mjs", "ui.cjs"]) {
    const content = fs.readFileSync(path.join(distDir, file), "utf8");
    assert.ok(
      content.startsWith('"use client";'),
      `${file} must start with "use client";`
    );
  }
  for (const file of ["web.mjs", "native.mjs", "ui.mjs"]) {
    const content = fs.readFileSync(path.join(distDir, file), "utf8");
    assert.ok(!content.includes('from "zod"'), `${file} must not import zod`);
    assert.ok(!content.includes("node:crypto"), `${file} must not import node:crypto`);
    assert.ok(!content.includes("node:zlib"), `${file} must not import node:zlib`);
  }
});

test("web exports and milestone pub/sub work cleanly", () => {
  assert.equal(typeof FunnelReplayHost, "function");
  assert.equal(maskReplayInputValue("Arbitrary Name", null, true), "************");
  const utm = extractUtmTags("?utm_source=x&utm_campaign=alice@example.com&foo=bar");
  assert.equal(utm.utmSource, "x");
  assert.equal(utm.utmCampaign, "[email]");
  assert.equal(utm.utmMedium, null);

  const received = [];
  const unsub = subscribeReplayMilestones((name, stage) => {
    received.push({ name, stage });
  });
  markReplayMilestone("checkout_start", "checkout");
  unsub();
  assert.deepEqual(received, [{ name: "checkout_start", stage: "checkout" }]);
});

test("web SSR, throwing sessionStorage, and malformed DOM nodes never throw", () => {
  // Pure SSR environment (no window / document)
  assert.equal(isAutomatedSessionBrowser(), true);
  assert.equal(isPrivacyOptedOut(), false);
  assert.equal(isDocumentVisibleForReplay(), false);
  assert.equal(hasDegenerateReplayViewport(), true);
  assert.equal(hasSpatialPointerCoords(null), false);
  assert.equal(buildElementTargetKey(null), "page");
  assert.equal(findSectionKey(null), null);
  assert.equal(isInteractiveTarget(null), false);
  assert.equal(extractCtaLabel(null), null);
  assert.deepEqual(computeClickCoords({}, null), {
    relX: null,
    relY: null,
    pageXRatio: 0,
    pageY: 0,
  });

  // Malformed DOM element + selector escaping + PII redaction + stateful /g CTA regex
  const fakeEl = {
    tagName: "BUTTON",
    closest(sel) {
      if (sel === "[data-track-id]" || sel.includes("button")) return this;
      return null;
    },
    getAttribute(name) {
      if (name === "data-track-id") return 'cta"alice@example.com';
      return null;
    },
    hasAttribute: () => false,
    getBoundingClientRect() {
      throw new Error("detached");
    },
  };
  const key = buildElementTargetKey(fakeEl);
  assert.ok(key.includes('[data-track-id="cta\\"[email]"]'));
  assert.ok(!key.includes("alice@example.com"));

  const statefulRe = /start/gi;
  const ctaBtn = {
    closest: () => ctaBtn,
    getAttribute: () => null,
    hasAttribute: () => false,
    textContent: "Start trial",
  };
  assert.equal(extractCtaLabel(ctaBtn, statefulRe), "Start trial");
  assert.equal(extractCtaLabel(ctaBtn, statefulRe), "Start trial");

  // Privacy-restricted sessionStorage throwing SecurityError falls back to in-memory store
  const prevWindow = globalThis.window;
  try {
    globalThis.window = {
      get sessionStorage() {
        throw new Error("SecurityError: storage disabled");
      },
    };
    const sampleState = {
      sessionId: "sess_mem_fallback_1",
      entryPath: "/",
      locale: "en",
      buildId: "web",
      deviceType: "desktop",
      viewportW: 1280,
      viewportH: 800,
      utm: {
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
        utmContent: null,
        utmTerm: null,
      },
      startedAtMs: Date.now(),
      sampledForReplay: false,
      seq: 0,
      sentBytes: 0,
      maxScrollPct: 0,
      clicks: 0,
      rageClicks: 0,
      deadClicks: 0,
      ctaClicked: false,
      ctaLabel: null,
      furthestStage: "entry",
      lastPath: "/",
    };
    writeFunnelSession(sampleState, "rk_sec_test");
    const restored = readFunnelSession("rk_sec_test");
    assert.equal(restored?.sessionId, "sess_mem_fallback_1");
    markReplayMilestone("paywall_hit", "paywall", { storageKey: "rk_sec_test" });
    assert.equal(readFunnelSession("rk_sec_test")?.furthestStage, "paywall");
    clearFunnelSession("rk_sec_test");
    assert.equal(readFunnelSession("rk_sec_test"), null);
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});

test("web transport respects beacon size ceiling, retries transient failures, and trips circuit breaker", async () => {
  const base = "https://transport.example.test/api/replays";
  resetTransportCircuitBreaker(base);
  const prevFetch = globalThis.fetch;
  const prevNavigator = globalThis.navigator;

  try {
    // Oversized heatmap batch on preferBeacon=true trims to <= MAX_BEACON_BYTES
    const beaconBlobs = [];
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        sendBeacon(_url, blob) {
          beaconBlobs.push(blob);
          return true;
        },
      },
    });
    const hugeEvents = Array.from({ length: 400 }, (_, i) => ({
      kind: "click",
      targetKey: `btn_${i}_${"x".repeat(200)}`,
    }));
    sendHeatmapBatch(
      base,
      {
        sessionId: "sess_beacon_fit_1",
        path: "/",
        platform: "web",
        buildId: "web",
        deviceType: "desktop",
        viewportW: 1280,
        viewportH: 800,
        durationMs: 1000,
        maxScrollPct: 50,
        clickCount: 400,
        rageClickCount: 0,
        deadClickCount: 0,
        ctaClicked: false,
        furthestStage: "entry",
        events: hugeEvents,
      },
      true
    );
    assert.equal(beaconBlobs.length, 1);
    assert.ok(beaconBlobs[0].size <= MAX_BEACON_BYTES);

    // sendReplayChunk retries 503 and succeeds on 2nd attempt
    let attempts = 0;
    globalThis.fetch = async () => {
      attempts += 1;
      return new Response(null, { status: attempts === 1 ? 503 : 202 });
    };
    const meta = {
      sessionId: "sess_retry_chunk_1",
      seq: 0,
      path: "/",
      platform: "web",
      buildId: "web",
      deviceType: "desktop",
      viewportW: 1280,
      viewportH: 800,
      durationMs: 1000,
      maxScrollPct: 0,
      clickCount: 0,
      rageClickCount: 0,
      deadClickCount: 0,
      ctaClicked: false,
      furthestStage: "entry",
    };
    const ok = await sendReplayChunk(base, meta, new Uint8Array([0x1f, 0x8b, 1, 2]), false);
    assert.equal(ok, true);
    assert.equal(attempts, 2);

    // A withdrawal during backoff cancels retries, even if the first call was allowed.
    let allowed = true, requests = 0;
    globalThis.fetch = async () => {
      requests++;
      allowed = false;
      return new Response(null, { status: 503 });
    };
    assert.equal(await sendReplayChunk(base, meta, new Uint8Array([1]), false, () => allowed), false);
    assert.equal(requests, 1);
    assert.equal(await sendReplayChunk(base, meta, new Uint8Array([1]), true, () => allowed), false);
    sendHeatmapBatch(base, { ...meta, events: [] }, true, () => { throw Error("unavailable"); });
    assert.equal(beaconBlobs.length, 1);
    resetTransportCircuitBreaker(base);

    // Repeated 500s trip circuit breaker and short-circuit subsequent requests
    let failCalls = 0;
    globalThis.fetch = async () => {
      failCalls += 1;
      return new Response(null, { status: 500 });
    };
    // preferBeacon=false does 3 attempts per call (1 + 2 retries); 2 calls = 6 failures >= 5 threshold
    await sendReplayChunk(base, meta, new Uint8Array([0x1f, 0x8b, 1]), false);
    await sendReplayChunk(base, meta, new Uint8Array([0x1f, 0x8b, 1]), false);
    assert.equal(isTransportCircuitOpen(base), true);
    const beforeBlocked = failCalls;
    const blocked = await sendReplayChunk(base, meta, new Uint8Array([0x1f, 0x8b, 1]), false);
    assert.equal(blocked, false);
    assert.equal(failCalls, beforeBlocked);
  } finally {
    resetTransportCircuitBreaker(base);
    globalThis.fetch = prevFetch;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: prevNavigator,
    });
  }
});

test("ui components SSR-render cleanly and helpers handle invalid dates/NaN", () => {
  assert.equal(typeof InternalAdminShell, "function");
  assert.equal(typeof ReplayDashboard, "function");
  assert.equal(typeof HeatmapDashboard, "function");
  assert.equal(formatDuration(125_000), "2:05");
  assert.equal(formatDuration(Number.NaN), "0:00");
  assert.equal(
    formatRelativeAge(new Date(Date.now() - 180_000).toISOString()),
    "3m ago"
  );
  assert.equal(formatRelativeAge("not-a-valid-date"), "-");
  assert.equal(stageBadgeTone("paid"), "rk-badge-emerald");
  assert.equal(stageBadgeTone("entry"), "rk-badge-slate");

  assert.equal(eventLabel("rage_click"), "Rage click");
  assert.equal(eventLabel("some_new_kind"), "Some new kind");
  assert.equal(eventLane("rage_tap"), "rage");
  assert.equal(eventLane("section_view"), "page");
  assert.equal(eventLane("milestone"), "step");
  assert.deepEqual(prettyTarget('[data-track-id="apply-promo"]'), {
    text: "apply-promo",
    isSelector: false,
  });
  assert.equal(prettyTarget("button.cta > span").isSelector, true);
  assert.equal(prettyTarget("checkout_start").isSelector, false);
  assert.equal(prettyTarget(null).text, "-");
  assert.equal(readableOn("#FFFFFF"), "#14181C");
  assert.equal(readableOn("#1D5B41"), "#FFFFFF");
  assert.equal(readableOn("not-a-colour"), undefined);
  assert.deepEqual(rulerMarks(12_000), [0, 2000, 4000, 6000, 8000, 10000, 12000]);
  assert.deepEqual(rulerMarks(0), [0]);

  const opts = buildStageFilterOptions(["entry", "chat", "signup", "paid"]);
  assert.ok(opts.some((o) => o.value === "dropped_after_entry"));
  assert.ok(opts.some((o) => o.value === "dropped_at_chat"));
  assert.ok(opts.some((o) => o.value === "dropped_at_signup"));

  // SSR render smoke check
  const replayHtml = renderToStaticMarkup(
    React.createElement(
      InternalAdminShell,
      { title: "Test Analytics", trackedPaths: ["/", "/pricing"] },
      React.createElement(ReplayDashboard, null)
    )
  );
  assert.ok(replayHtml.includes("Test Analytics"));
  assert.ok(replayHtml.includes(">Replays<"));
  assert.ok(replayHtml.includes('data-rk-theme="light"'));
  // The five timeline lanes render even before a session loads.
  for (const lane of ["Clicks", "Rage clicks", "Dead clicks", "Pages, sections", "Funnel steps"]) {
    assert.ok(replayHtml.includes(lane), `missing lane ${lane}`);
  }

  const heatmapHtml = renderToStaticMarkup(
    React.createElement(
      InternalAdminShell,
      { title: "Test Analytics", trackedPaths: ["/", "/pricing"] },
      React.createElement(HeatmapDashboard, null)
    )
  );
  assert.ok(heatmapHtml.includes("Page preview for /"));

  const darkHtml = renderToStaticMarkup(
    React.createElement(
      InternalAdminShell,
      { title: "Test Analytics", theme: "dark", accentColor: "#FFD400" },
      React.createElement(HeatmapDashboard, null)
    )
  );
  assert.ok(darkHtml.includes('data-rk-theme="dark"'));
  // A light accent gets dark text on top of it.
  assert.ok(darkHtml.includes("--rk-on-accent:#14181C"));
});

test("strict web capture allows only exact public pages, including locale prefixes", () => {
  const paths = ["/", "/pricing"];
  const matches = (pathname, search = "", hash = "") =>
    isCapturePathAllowed({ pathname, search, hash }, paths, ["fr"]);
  assert.ok(matches("/"));
  assert.ok(matches("/fr/pricing/"));
  assert.ok(!matches("/pricing/account"));
  assert.ok(!matches("/fr/profile"));
  assert.ok(!matches("/fr/pricing", "?source=private"));
  assert.ok(!matches("/pricing#private"));
  assert.ok(!matches("/", "", "#token"));
  assert.ok(!isCapturePathAllowed({ pathname: "/", search: "", hash: "" }, []));
});
