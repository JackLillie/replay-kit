import test from "node:test";
import assert from "node:assert/strict";
import { createNativeReplayClient } from "../dist/native.mjs";

test("React Native SDK tracks screens, normalized taps, rage taps, PII redaction, and offline retry queue", async () => {
  const memStore = new Map();
  const storage = {
    getItem: (k) => memStore.get(k) ?? null,
    setItem: (k, v) => {
      memStore.set(k, v);
    },
    removeItem: (k) => {
      memStore.delete(k);
    },
  };

  let failNetwork = true;
  const sentPayloads = [];
  const sentHeaders = [];

  const client = createNativeReplayClient({
    apiBaseUrl: "https://api.example.com/api/replays",
    platform: "ios",
    buildId: "2.0.1",
    funnelStages: ["entry", "record", "paywall", "checkout", "paid"],
    clientKey: "mobile-key-1",
    storage,
    flushIntervalMs: 0,
    fetchImpl: async (_url, init) => {
      if (failNetwork) throw new Error("offline");
      sentHeaders.push(init.headers);
      sentPayloads.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    },
  });

  const sid = client.startSession({
    screen: "Home",
    viewportW: 390,
    viewportH: 844,
    locale: "en",
  });
  assert.ok(sid && sid.length >= 8);

  client.trackScreen("Paywall", { stage: "paywall" });
  // 3 rapid taps at same spot -> triggers rage_tap
  client.trackTap({
    x: 195,
    y: 600,
    screenWidth: 390,
    screenHeight: 844,
    targetKey: "cta_alice@example.com",
    ctaLabel: "Subscribe",
  });
  client.trackTap({ x: 196, y: 601, screenWidth: 390, screenHeight: 844 });
  client.trackTap({ x: 197, y: 602, screenWidth: 390, screenHeight: 844 });
  client.trackScroll(85, "pricing-cards");
  client.trackMilestone("start_trial", "checkout");

  // Offline flush queues batch in storage
  const offlineRes = await client.flush();
  assert.equal(offlineRes.sent, 0);
  assert.ok(offlineRes.queued >= 1);
  assert.ok(memStore.size > 0);

  // Network returns -> flush delivers queued batch and clears storage
  failNetwork = false;
  const onlineRes = await client.flush();
  assert.ok(onlineRes.sent >= 1);
  assert.equal(onlineRes.queued, 0);
  assert.equal(sentHeaders[0]["x-replay-platform"], "ios");
  assert.equal(sentHeaders[0]["x-replay-client-key"], "mobile-key-1");

  const payload = sentPayloads[0];
  assert.equal(payload.platform, "ios");
  assert.equal(payload.furthestStage, "checkout");
  assert.equal(payload.rageClickCount, 1);
  assert.equal(payload.maxScrollPct, 85);
  assert.ok(
    payload.events.some(
      (e) =>
        e.kind === "tap" &&
        e.targetKey.includes("[email]") &&
        !e.targetKey.includes("alice@example.com")
    )
  );
  assert.ok(payload.events.some((e) => e.kind === "rage_tap"));

  client.reset();
});
