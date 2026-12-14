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

test("React Native SDK enforces batch chunking, hydration concurrency, timeouts, drop/retry semantics, and input safety", async () => {
  // 1. Batch chunking <= 80 events per batch (prevents 400 server rejections)
  const sent = [];
  const chunkClient = createNativeReplayClient({
    apiBaseUrl: "https://api.example.com/api/replays",
    platform: "android",
    flushIntervalMs: 0,
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(null, { status: 202 });
    },
  });
  chunkClient.startSession({
    screen: "Feed",
    viewportW: Number.NaN,
    viewportH: 800,
    locale: "",
    utm: { utmCampaign: "alice@example.com" },
  });
  // Emit 110 scroll section events while network fetch pauses on first auto-flush? No, send directly.
  // Actually push 110 events while temporarily failing, then flush
  for (let i = 0; i < 110; i++) {
    chunkClient.trackScroll(Math.min(100, i), `sec_${i}`);
  }
  await chunkClient.flush();
  assert.ok(sent.length >= 2);
  for (const batch of sent) {
    assert.ok(batch.events.length <= 80, `Batch exceeded 80 events: ${batch.events.length}`);
    assert.equal(batch.locale, null);
    assert.equal(batch.viewportW, 390);
    assert.equal(batch.utmCampaign, "[email]");
  }
  chunkClient.dispose();

  // 2. Hydration race + permanent 413 drop vs transient 503 maxRetries drop
  const preHydrated = JSON.stringify([
    {
      sessionId: "persisted_sess_1",
      path: "screen:Old",
      platform: "ios",
      buildId: "1.0",
      deviceType: "mobile",
      viewportW: 390,
      viewportH: 844,
      durationMs: 1000,
      maxScrollPct: 10,
      clickCount: 0,
      rageClickCount: 0,
      deadClickCount: 0,
      ctaClicked: false,
      furthestStage: "entry",
      events: [],
    },
  ]);
  const store = new Map([["rk_race_test", preHydrated]]);
  const slowStorage = {
    getItem: async (k) => {
      await new Promise((r) => setTimeout(r, 15));
      return store.get(k) ?? null;
    },
    setItem: async (k, v) => {
      store.set(k, v);
    },
    removeItem: async (k) => {
      store.delete(k);
    },
  };
  const statuses = [413, 503, 503];
  const seenSessions = [];
  const retryClient = createNativeReplayClient({
    apiBaseUrl: "https://api.example.com/api/replays",
    platform: "ios",
    storage: slowStorage,
    queueStorageKey: "rk_race_test",
    maxRetriesPerBatch: 2,
    flushIntervalMs: 0,
    fetchImpl: async (_url, init) => {
      const b = JSON.parse(init.body);
      seenSessions.push(b.sessionId);
      const code = statuses.shift() ?? 202;
      return new Response(null, { status: code });
    },
  });
  retryClient.startSession({ screen: "New", viewportW: 390, viewportH: 844 });
  // Trigger two overlapping flushes while hydration is in flight
  await Promise.all([retryClient.flush(), retryClient.flush()]);
  // Persisted batch got 413 (permanently dropped), new batch got 503 (attempt 1, queued)
  assert.ok(seenSessions.includes("persisted_sess_1"));
  assert.equal(retryClient.getQueuedBatchCount(), 1);

  // Second 503 hits maxRetriesPerBatch=2 -> drops poison batch instead of blocking forever
  await retryClient.flush({ force: true });
  assert.equal(retryClient.getQueuedBatchCount(), 0);
  retryClient.dispose();

  // 3. Hung fetch aborts via requestTimeoutMs without wedging flushing state
  let aborted = false;
  const timeoutClient = createNativeReplayClient({
    apiBaseUrl: "https://api.example.com/api/replays",
    platform: "ios",
    flushIntervalMs: 0,
    requestTimeoutMs: 60,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new Error("aborted"));
        });
      }),
  });
  timeoutClient.startSession({ screen: "Slow", viewportW: 390, viewportH: 844 });
  // Ignore NaN tap cleanly
  timeoutClient.trackTap({
    x: Number.NaN,
    y: 100,
    screenWidth: 390,
    screenHeight: 844,
  });
  const res = await timeoutClient.flush();
  assert.equal(aborted, true);
  assert.equal(res.sent, 0);
  assert.equal(res.queued, 1);
  timeoutClient.handleAppStateChange("background");
  timeoutClient.dispose();
});
