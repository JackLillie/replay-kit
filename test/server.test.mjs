import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { chunkMetaSchema, heatmapBatchSchema, SESSION_REPLAY_LIMITS } from "../dist/core.mjs";
import {
  ReplayStorage,
  buildSafeR2ChunkKey,
  buildSafeR2Prefix,
  createExpressReplayHandlers,
  createNextReplayHandlers,
  createReplayService,
  decodeChunkMeta,
  extractApiKey,
  generatePostgresMigrationSql,
  isAllowedReplayOrigin,
  resolvePrivateReplayBucket,
  resolveTableNames,
  timingSafeCompareStrings,
  validateGzippedRrwebChunk,
  verifyStaticApiKey,
} from "../dist/server.mjs";

function createMockDb() {
  const sessions = new Map();
  const chunks = new Map();
  const events = [];

  return {
    sessions,
    chunks,
    events,
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, " ").trim();
      if (s.startsWith("INSERT INTO demo_session_replay ")) {
        const hasReplay = s.includes("has_replay,");
        const sessionId = params[1];
        const existing = sessions.get(sessionId);
        assert.match(s, /\$27, \$28, \$31, \$29, \$30 \) ON CONFLICT/);
        assert.ok(s.includes("started_at = LEAST(demo_session_replay.started_at, EXCLUDED.started_at)"));
        const started = params[30].toISOString();
        const nowIso = params[28].toISOString();
        const row = existing
          ? {
              ...existing,
              started_at: existing.started_at < started ? existing.started_at : started,
              expires_at: params[29].toISOString(),
              duration_ms: Math.max(existing.duration_ms, params[17]),
              max_scroll_pct: Math.max(existing.max_scroll_pct, params[18]),
              click_count: Math.max(existing.click_count, params[19]),
              rage_click_count: Math.max(existing.rage_click_count, params[20]),
              dead_click_count: Math.max(existing.dead_click_count, params[21]),
              cta_clicked: existing.cta_clicked || params[22],
              cta_label: existing.cta_label ?? params[23],
              furthest_stage: params[24],
              last_path: params[25] ?? existing.last_path,
              has_replay: existing.has_replay || hasReplay,
              last_seen_at: nowIso,
            }
          : {
              id: params[0],
              session_id: sessionId,
              path: params[2],
              platform: params[3],
              locale: params[4],
              build_id: params[5],
              variant: params[6],
              utm_source: params[7],
              utm_medium: params[8],
              utm_campaign: params[9],
              utm_content: params[10],
              utm_term: params[11],
              device_type: params[12],
              in_app_browser: params[13],
              viewport_w: params[14],
              viewport_h: params[15],
              country: params[16],
              duration_ms: params[17],
              max_scroll_pct: params[18],
              click_count: params[19],
              rage_click_count: params[20],
              dead_click_count: params[21],
              cta_clicked: params[22],
              cta_label: params[23],
              furthest_stage: params[24],
              last_path: params[25],
              has_replay: hasReplay,
              chunk_count: 0,
              total_bytes: 0,
              storage_backend: params[26],
              r2_date_prefix: params[27],
              started_at: started,
              last_seen_at: nowIso,
              expires_at: params[29].toISOString(),
            };
        sessions.set(sessionId, row);
        return { rows: [row], rowCount: 1 };
      }
      if (s.startsWith("INSERT INTO demo_session_replay_chunk ")) {
        const [sid, seq, payload] = params;
        const list = chunks.get(sid) ?? [];
        list.push({ seq, payload });
        chunks.set(sid, list);
        return { rows: [], rowCount: 1 };
      }
      if (s.startsWith("UPDATE demo_session_replay SET chunk_count")) {
        const row = sessions.get(params[0]);
        row.chunk_count = Math.max(row.chunk_count, params[1]);
        row.total_bytes += params[2];
        row.has_replay = true;
        return {
          rows: [{ chunk_count: row.chunk_count, total_bytes: row.total_bytes }],
          rowCount: 1,
        };
      }
      if (s.startsWith("INSERT INTO demo_heatmap_event")) {
        for (let i = 0; i < params.length; i += 19) {
          events.push({
            id: params[i],
            session_id: params[i + 1],
            path: params[i + 2],
            platform: params[i + 3],
            kind: params[i + 8],
            target_key: params[i + 9],
            section_key: params[i + 10],
            rel_x: params[i + 11],
            rel_y: params[i + 12],
            page_x_ratio: params[i + 13],
            page_y: params[i + 14],
            scroll_pct: params[i + 15],
            dwell_ms: params[i + 16],
            created_at:
              params[i + 17] instanceof Date
                ? params[i + 17].toISOString()
                : new Date().toISOString(),
          });
        }
        return { rows: [], rowCount: params.length / 19 };
      }
      if (s.startsWith("SELECT count(*)::text AS total FROM demo_session_replay")) {
        return { rows: [{ total: String(sessions.size) }], rowCount: 1 };
      }
      if (s.startsWith("SELECT DISTINCT utm_campaign")) {
        return { rows: [], rowCount: 0 };
      }
      if (s.startsWith("SELECT * FROM demo_session_replay WHERE session_id = $1")) {
        const row = sessions.get(params[0]);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (s.startsWith("SELECT * FROM demo_session_replay")) {
        return { rows: [...sessions.values()], rowCount: sessions.size };
      }
      if (s.startsWith("SELECT payload FROM demo_session_replay_chunk")) {
        return { rows: chunks.get(params[0]) ?? [], rowCount: (chunks.get(params[0]) ?? []).length };
      }
      if (s.startsWith("SELECT id, kind, target_key")) {
        const list = events.filter((e) => e.session_id === params[0]);
        return { rows: list, rowCount: list.length };
      }
      if (s.startsWith("DELETE FROM demo_session_replay WHERE session_id = $1")) {
        const row = sessions.get(params[0]);
        if (!row) return { rows: [], rowCount: 0 };
        sessions.delete(params[0]);
        chunks.delete(params[0]);
        return { rows: [row], rowCount: 1 };
      }
      if (s.startsWith("DELETE FROM demo_heatmap_event WHERE session_id = $1")) {
        return { rows: [], rowCount: 1 };
      }
      if (s.startsWith("SELECT path, platform, device_type")) {
        return { rows: [...sessions.values()], rowCount: sessions.size };
      }
      if (s.startsWith("SELECT session_id, r2_date_prefix, storage_backend")) {
        return { rows: [], rowCount: 0 };
      }
      if (s.startsWith("DELETE FROM demo_session_replay WHERE expires_at")) {
        return { rows: [], rowCount: 0 };
      }
      if (s.startsWith("DELETE FROM demo_heatmap_event WHERE expires_at")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
}

test("DDL generator enforces safe table prefixes and outputs prefixed tables/grants", () => {
  assert.throws(() => resolveTableNames("Bad-Prefix!"));
  const names = resolveTableNames("demo_");
  assert.equal(names.replay, "demo_session_replay");
  assert.equal(names.chunk, "demo_session_replay_chunk");
  assert.equal(names.heatmap, "demo_heatmap_event");

  const sql = generatePostgresMigrationSql({
    tablePrefix: "demo_",
    grantWriteRoles: ["demo_app"],
    grantReadonlyRoles: ["demo_readonly"],
  });
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS demo_session_replay"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS demo_session_replay_chunk"));
  assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS demo_heatmap_event"));
  assert.ok(sql.includes("GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE demo_session_replay TO demo_app;"));
  assert.ok(sql.includes("GRANT SELECT ON TABLE demo_heatmap_event TO demo_readonly;"));
});

test("storage strictly refuses writing replays to public buckets", () => {
  assert.equal(resolvePrivateReplayBucket({}, {}), null);
  assert.throws(
    () =>
      resolvePrivateReplayBucket(
        { replayBucketName: "media-public", publicBucketNames: ["media-public"] },
        {}
      ),
    /Refusing to write session replays to public bucket/
  );
  assert.throws(
    () =>
      resolvePrivateReplayBucket(
        {},
        { R2_REPLAY_BUCKET_NAME: "public-cdn", R2_BUCKET_NAME: "public-cdn" }
      ),
    /Refusing to write session replays to public bucket/
  );
  assert.equal(
    resolvePrivateReplayBucket(
      {},
      { R2_REPLAY_BUCKET_NAME: "private-replays", R2_BUCKET_NAME: "public-cdn" }
    ),
    "private-replays"
  );
});

test("static key auth fails closed (503) when unset and rejects bad keys (401)", () => {
  const unset = verifyStaticApiKey("abc", "");
  assert.equal(unset.ok, false);
  if (!unset.ok) assert.equal(unset.status, 503);

  const missing = verifyStaticApiKey(null, "secret-key-123");
  assert.equal(missing.ok, false);
  if (!missing.ok) assert.equal(missing.status, 401);

  const wrong = verifyStaticApiKey("wrong-key-456", "secret-key-123");
  assert.equal(wrong.ok, false);
  if (!wrong.ok) assert.equal(wrong.status, 401);

  assert.equal(verifyStaticApiKey("secret-key-123", "secret-key-123").ok, true);
  assert.equal(
    extractApiKey(new Headers({ Authorization: "Bearer my-token" })),
    "my-token"
  );
  assert.equal(extractApiKey({ "x-api-key": "alt-token" }), "alt-token");
});

test("gzip validator and origin guards enforce limits and allow native mobile when enabled", () => {
  const validGz = gzipSync(
    Buffer.from(JSON.stringify([{ type: 2, timestamp: Date.now(), data: {} }]))
  );
  assert.equal(validateGzippedRrwebChunk(validGz).ok, true);
  assert.equal(validateGzippedRrwebChunk(Buffer.from("plain")).ok, false);

  assert.equal(
    isAllowedReplayOrigin(new Headers({ origin: "https://example.com" }), {
      allowedOrigins: ["https://example.com"],
    }),
    true
  );
  assert.equal(
    isAllowedReplayOrigin(new Headers({ origin: "https://evil.example" }), {
      allowedOrigins: ["https://example.com"],
    }),
    false
  );
  assert.equal(
    isAllowedReplayOrigin(
      new Headers({ "x-replay-platform": "ios", "x-replay-client-key": "mob123" }),
      {
        allowedOrigins: ["https://example.com"],
        allowNativeClients: true,
        mobileClientKey: "mob123",
      }
    ),
    true
  );
});

test("Next.js and Express adapters ingest heatmap + chunk, inspect detail, and delete", async () => {
  const db = createMockDb();
  const service = createReplayService({
    db,
    tablePrefix: "demo_",
    siteOrigin: "https://example.com",
    allowedOrigins: ["https://example.com"],
    funnelStages: ["entry", "signup", "checkout", "paid"],
    mcpKey: "top-secret-key",
  });

  const nextHandlers = createNextReplayHandlers(service);
  const heatReq = new Request("https://example.com/api/replays/heatmap", {
    method: "POST",
    headers: {
      origin: "https://example.com",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36",
      "content-type": "text/plain",
      "cf-ipcountry": "GB",
    },
    body: JSON.stringify({
      sessionId: "sess_demo_0001",
      path: "/",
      deviceType: "desktop",
      viewportW: 1440,
      viewportH: 900,
      durationMs: 12000,
      maxScrollPct: 60,
      clickCount: 2,
      furthestStage: "signup",
      events: [
        {
          kind: "click",
          targetKey: '[data-track-id="hero-cta"]',
          pageXRatio: 0.5,
          pageY: 320,
        },
      ],
    }),
  });
  const heatRes = await nextHandlers.handleHeatmapPost(heatReq);
  assert.equal(heatRes.status, 202);

  const gz = gzipSync(
    Buffer.from(
      JSON.stringify([
        { type: 2, timestamp: Date.now() - 5000, data: {} },
        { type: 3, timestamp: Date.now(), data: { source: 2 } },
      ])
    )
  );
  const metaB64 = Buffer.from(
    JSON.stringify({
      sessionId: "sess_demo_0001",
      seq: 0,
      path: "/",
      deviceType: "desktop",
      viewportW: 1440,
      viewportH: 900,
      durationMs: 15000,
      furthestStage: "signup",
    })
  ).toString("base64url");

  const chunkReq = new Request(
    `https://example.com/api/replays/chunk?m=${metaB64}`,
    {
      method: "POST",
      headers: {
        origin: "https://example.com",
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36",
        "content-type": "application/octet-stream",
      },
      body: gz,
    }
  );
  const chunkRes = await nextHandlers.handleChunkPost(chunkReq);
  assert.equal(chunkRes.status, 202);

  // Unauthenticated internal GET -> 401
  const unauthRes = await nextHandlers.handleListReplaysGet(
    new Request("https://example.com/api/internal/replays")
  );
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("x-robots-tag"), "noindex, nofollow");

  // Authenticated detail GET -> 200 with reconstructed events
  const detailRes = await nextHandlers.handleReplayDetailGet(
    new Request("https://example.com/api/internal/replays/sess_demo_0001", {
      headers: { "x-api-key": "top-secret-key" },
    }),
    "sess_demo_0001"
  );
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.session.sessionId, "sess_demo_0001");
  assert.equal(detail.events.length, 2);

  // Express adapter list + delete
  const expressHandlers = createExpressReplayHandlers(service);
  let statusCode = 0;
  let jsonBody = null;
  const mockRes = {
    setHeader() {},
    status(c) {
      statusCode = c;
      return this;
    },
    json(b) {
      jsonBody = b;
      return this;
    },
    end() {},
  };
  await expressHandlers.listReplaysGet(
    { headers: { authorization: "Bearer top-secret-key" }, query: {} },
    mockRes
  );
  assert.equal(statusCode, 200);
  assert.equal(jsonBody.total, 1);

  await expressHandlers.replayDelete(
    {
      headers: { "x-api-key": "top-secret-key" },
      params: { sessionId: "sess_demo_0001" },
    },
    mockRes
  );
  assert.equal(statusCode, 200);
  assert.equal(jsonBody.ok, true);
});

test("security: gzip bomb rejection, timing-safe auth, R2 key traversal guard, and DDL RLS validation", () => {
  // 10MB of zeros compresses to ~10KB gzip (<256KB limit) but exceeds 2MB decompressed limit
  const zipBomb = gzipSync(Buffer.alloc(10 * 1024 * 1024, 0x30));
  assert.ok(zipBomb.length < 32 * 1024);
  const t0 = performance.now();
  const bombRes = validateGzippedRrwebChunk(zipBomb);
  const bombMs = performance.now() - t0;
  assert.equal(bombRes.ok, false);
  if (!bombRes.ok) assert.equal(bombRes.reason, "gunzip_failed_or_too_large");
  assert.ok(bombMs < 150, `Gzip bomb rejection took ${bombMs.toFixed(1)}ms`);

  // Timing-safe constant-length digest comparison across mismatched lengths & unicode
  assert.equal(timingSafeCompareStrings("short", "much-longer-secret-key"), false);
  assert.equal(timingSafeCompareStrings("café-secret", "café-secret"), true);
  assert.equal(extractApiKey({ "x-api-key": "a".repeat(5000) }), null);

  // Oversized chunk meta rejected cleanly without JSON parse DoS
  assert.equal(decodeChunkMeta({}, "A".repeat(10_000)), null);

  // R2 object key path-traversal & case-insensitive public bucket refusal
  assert.equal(
    buildSafeR2ChunkKey("2026-12-14", "sess_safe_1234", 3),
    "replays/2026-12-14/sess_safe_1234/0003.json.gz"
  );
  assert.throws(() => buildSafeR2Prefix("../2026-12-14", "sess_safe_1234"));
  assert.throws(() => buildSafeR2Prefix("2026-12-14", "../../other"));
  assert.throws(() => buildSafeR2ChunkKey("2026-12-14", "sess_safe_1234", -1));
  assert.throws(() => buildSafeR2ChunkKey("2026-12-14", "sess_safe_1234", 999));
  assert.throws(
    () =>
      resolvePrivateReplayBucket(
        { replayBucketName: "Public-CDN", publicBucketNames: ["public-cdn"] },
        {}
      ),
    /Refusing to write session replays to public bucket/
  );

  // DDL emits hot composite & partial indexes and blocks unsafe RLS expressions
  const sql = generatePostgresMigrationSql({ tablePrefix: "perf_" });
  assert.ok(sql.includes("perf_session_replay_started_idx"));
  assert.ok(sql.includes("perf_session_replay_path_device_started_idx"));
  assert.ok(sql.includes("perf_session_replay_rage_started_idx"));
  assert.ok(sql.includes("perf_heatmap_event_path_kind_created_idx"));
  assert.ok(sql.includes("perf_heatmap_event_section_view_idx"));
  assert.throws(() =>
    generatePostgresMigrationSql({
      enableRls: true,
      rlsPolicyExpression: "true; DROP TABLE users;--",
    })
  );
});

test("security & reliability: streaming body 413 DoS guard, R2 concurrent read/delete, and batched TTL purge", async () => {
  const db = createMockDb();
  const service = createReplayService({
    db,
    tablePrefix: "demo_",
    siteOrigin: "https://example.com",
    allowedOrigins: ["https://example.com"],
    mcpKey: "secret-key",
  });
  const nextHandlers = createNextReplayHandlers(service, {
    authorizeAdmin: () => {
      throw new Error("auth db down");
    },
  });

  // Streaming oversized body must abort early with 413 without consuming unbounded chunks
  let chunksPulled = 0;
  const giantStream = new ReadableStream({
    pull(controller) {
      chunksPulled += 1;
      controller.enqueue(new Uint8Array(64 * 1024));
      if (chunksPulled >= 100) controller.close();
    },
  });
  const bigReq = new Request("https://example.com/api/replays/heatmap", {
    method: "POST",
    headers: {
      origin: "https://example.com",
      "user-agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36",
    },
    body: giantStream,
    duplex: "half",
  });
  const res413 = await nextHandlers.handleHeatmapPost(bigReq);
  assert.equal(res413.status, 413);
  assert.ok(chunksPulled <= 4, `Expected early stream abort, pulled ${chunksPulled} chunks`);

  // Throwing authorizeAdmin fails closed with 401
  const errAuthRes = await nextHandlers.handleListReplaysGet(
    new Request("https://example.com/api/internal/replays?__proto__=polluted")
  );
  assert.equal(errAuthRes.status, 401);
  assert.equal(({}).polluted, undefined);

  // PII scrubbing on UTM tags, variant, and navigation query params on ingest
  await service.ingestHeatmapBatch(
    {
      sessionId: "sess_pii_check_1",
      path: "/",
      platform: "web",
      buildId: "web",
      variant: "alice@example.com",
      utmCampaign: "user_alice@example.com",
      deviceType: "desktop",
      viewportW: 1280,
      viewportH: 800,
      durationMs: 1000,
      maxScrollPct: 20,
      clickCount: 0,
      rageClickCount: 0,
      deadClickCount: 0,
      ctaClicked: false,
      furthestStage: "entry",
      events: [
        {
          kind: "navigation",
          targetKey: "https://example.com/pricing?token=secret&utm_source=ads",
        },
      ],
    },
    { country: "US", inAppBrowser: null }
  );
  const savedSess = db.sessions.get("sess_pii_check_1");
  assert.equal(savedSess.variant, "[email]");
  assert.ok(!savedSess.utm_campaign.includes("alice@example.com"));
  assert.equal(db.events[0].target_key, "/pricing?utm_source=ads");

  // R2 storage concurrent read ignores unsafe keys and deletes paginated pages
  const gz0 = gzipSync(Buffer.from(JSON.stringify([{ type: 2, timestamp: 100 }])));
  const gz1 = gzipSync(Buffer.from(JSON.stringify([{ type: 3, timestamp: 200 }])));
  const deletedKeys = [];
  let listCalls = 0;
  const mockS3 = {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === "ListObjectsV2Command") {
        listCalls += 1;
        if (listCalls === 1) {
          return {
            Contents: [
              { Key: "replays/2026-12-14/sess_r2_0001/0000.json.gz" },
              { Key: "replays/2026-12-14/sess_r2_0001/0001.json.gz" },
              { Key: "replays/2026-12-14/sess_r2_0001/../../evil.json.gz" },
            ],
            IsTruncated: false,
          };
        }
        return {
          Contents: [
            { Key: "replays/2026-12-14/sess_r2_0001/0000.json.gz" },
          ],
          IsTruncated: false,
        };
      }
      if (name === "GetObjectCommand") {
        const buf = cmd.input.Key.endsWith("0000.json.gz") ? gz0 : gz1;
        return { Body: { transformToByteArray: async () => buf } };
      }
      if (name === "DeleteObjectsCommand") {
        for (const o of cmd.input.Delete.Objects) deletedKeys.push(o.Key);
        return {};
      }
      return {};
    },
  };
  const storage = new ReplayStorage({
    db,
    tables: resolveTableNames("demo_"),
    r2: { replayBucketName: "private-replays", s3Client: mockS3 },
    env: {},
  });
  const evs = await storage.readEvents({
    sessionId: "sess_r2_0001",
    datePrefix: "2026-12-14",
    storageBackend: "r2",
  });
  assert.equal(evs.length, 2);
  await storage.deleteR2Chunks({
    sessionId: "sess_r2_0001",
    datePrefix: "2026-12-14",
  });
  assert.deepEqual(deletedKeys, [
    "replays/2026-12-14/sess_r2_0001/0000.json.gz",
  ]);

  // Batched TTL purge cleans R2 sessions before deleting exact session IDs and batches heatmap deletes
  const deletedSessionBatches = [];
  let expiredLeft = [
    { session_id: "exp_sess_0001", r2_date_prefix: "2026-11-01", storage_backend: "postgres" },
    { session_id: "exp_sess_0002", r2_date_prefix: "2026-11-01", storage_backend: "postgres" },
    { session_id: "exp_sess_0003", r2_date_prefix: "2026-11-01", storage_backend: "postgres" },
  ];
  let heatmapExpired = 5;
  const purgeDb = {
    async query(sql, params = []) {
      const s = sql.replace(/\s+/g, " ").trim();
      if (s.startsWith("SELECT session_id, r2_date_prefix")) {
        const batch = expiredLeft.splice(0, params[0]);
        return { rows: batch, rowCount: batch.length };
      }
      if (s.includes("DELETE FROM p_session_replay WHERE session_id = ANY")) {
        deletedSessionBatches.push(params[0]);
        return { rows: [], rowCount: params[0].length };
      }
      if (s.includes("DELETE FROM p_heatmap_event WHERE id IN")) {
        const take = Math.min(heatmapExpired, params[0]);
        heatmapExpired -= take;
        return { rows: [], rowCount: take };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const purgeSvc = createReplayService({
    db: purgeDb,
    tablePrefix: "p_",
    siteOrigin: "https://example.com",
  });
  const purged = await purgeSvc.purgeExpiredReplays({
    sessionBatchSize: 2,
    heatmapBatchSize: 2,
    maxBatches: 10,
  });
  assert.equal(purged.deletedSessions, 3);
  assert.equal(purged.deletedHeatmapEvents, 5);
  assert.equal(deletedSessionBatches.length, 2);
  assert.deepEqual(deletedSessionBatches[0], ["exp_sess_0001", "exp_sess_0002"]);
  assert.deepEqual(deletedSessionBatches[1], ["exp_sess_0003"]);
});

test("micro-benchmark: single-pass funnel overview & heatmap aggregation on 10,000 sessions", async () => {
  const stages = ["entry", "engage", "signup", "paywall", "checkout", "paid"];
  const paths = ["/", "/pricing", "/signup"];
  const devices = ["mobile", "tablet", "desktop"];
  const bigRows = Array.from({ length: 10_000 }, (_, i) => ({
    path: paths[i % 3],
    platform: i % 5 === 0 ? "ios" : "web",
    device_type: devices[i % 3],
    duration_ms: (i % 120) * 1000,
    max_scroll_pct: i % 101,
    viewport_h: 844,
    click_count: i % 8,
    rage_click_count: i % 15 === 0 ? 1 : 0,
    dead_click_count: i % 9 === 0 ? 1 : 0,
    cta_clicked: i % 4 === 0,
    furthest_stage: stages[i % stages.length],
    has_replay: i % 2 === 0,
  }));
  const benchDb = {
    async query(sql) {
      if (sql.includes("FROM b_session_replay")) {
        return { rows: bigRows, rowCount: bigRows.length };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const svc = createReplayService({
    db: benchDb,
    tablePrefix: "b_",
    siteOrigin: "https://example.com",
    funnelStages: stages,
  });

  const t0 = performance.now();
  const overview = await svc.getFunnelOverview({ days: 7 });
  const overviewMs = performance.now() - t0;

  const t1 = performance.now();
  const heatmap = await svc.getHeatmapSummary({ path: "/", days: 7 });
  const heatmapMs = performance.now() - t1;

  assert.equal(overview.totalSessions, 10_000);
  assert.equal(heatmap.totalSessions, 10_000);
  assert.ok(overviewMs < 150, `10k funnel overview took ${overviewMs.toFixed(1)}ms`);
  assert.ok(heatmapMs < 100, `10k heatmap summary took ${heatmapMs.toFixed(1)}ms`);
});

test("events keep their own time in the session, not the batch arrival time", async () => {
  const db = createMockDb();
  const service = createReplayService({
    db,
    tablePrefix: "demo_",
    siteOrigin: "https://example.com",
    allowedOrigins: ["https://example.com"],
    trackedPaths: ["/"],
  });
  await service.ingestHeatmapBatch(
    {
      sessionId: "sess_event_times_1",
      path: "/",
      platform: "web",
      buildId: "web",
      deviceType: "desktop",
      viewportW: 1280,
      viewportH: 800,
      durationMs: 10_000,
      maxScrollPct: 40,
      clickCount: 2,
      rageClickCount: 0,
      deadClickCount: 0,
      ctaClicked: false,
      furthestStage: "entry",
      events: [
        { kind: "click", targetKey: "#first", tMs: 2_000 },
        { kind: "click", targetKey: "#second", tMs: 9_000 },
        { kind: "click", targetKey: "#legacy" },
      ],
    },
    { country: "GB", inAppBrowser: null }
  );
  const started = new Date(db.sessions.get("sess_event_times_1").started_at).getTime();
  const at = (key) =>
    new Date(db.events.find((e) => e.target_key === key).created_at).getTime();
  assert.equal(at("#first") - started, 2_000);
  assert.equal(at("#second") - started, 9_000);
  // A client that sends no time falls back to the arrival time, as before.
  assert.equal(at("#legacy") - started, 10_000);
});

test("chunks and heatmaps keep the earliest visit start in either arrival order", async () => {
  const db = createMockDb();
  const service = createReplayService({
    db, tablePrefix: "demo_", siteOrigin: "https://example.com", retentionDays: 1,
  });
  const ctx = { country: null, inAppBrowser: null };
  for (const chunkFirst of [true, false]) {
    const sessionId = chunkFirst ? "chunk_first" : "heatmap_first";
    const base = { sessionId, path: "/", deviceType: "desktop", viewportW: 1280, viewportH: 800 };
    const row = () => db.sessions.get(sessionId);
    const chunk = (durationMs, seq) => service.ingestReplayChunk(
      chunkMetaSchema.parse({ ...base, durationMs, seq }), gzipSync("[]"), ctx
    );
    const batch = (durationMs) => service.ingestHeatmapBatch(
      heatmapBatchSchema.parse({
        ...base, durationMs, events: [{ kind: "navigation", targetKey: "/", tMs: 0 }],
      }), ctx
    );
    const [first, second] = chunkFirst ? [chunk, batch] : [batch, chunk];
    await first(11_380, 0);
    const initial = row();
    assert.equal(Date.parse(initial.last_seen_at) - Date.parse(initial.started_at), 11_380);
    assert.equal(Date.parse(initial.expires_at) - Date.parse(initial.last_seen_at), 86_400_000);
    assert.equal(initial.r2_date_prefix, initial.last_seen_at.slice(0, 10));
    if (!chunkFirst) assert.equal(initial.started_at, db.events.at(-1).created_at);

    // A less delayed upload can correct the estimate in either direction of delivery.
    await second(30_000, 0);
    const corrected = row().started_at;
    assert.ok(corrected < initial.started_at);
    assert.equal(Date.parse(row().last_seen_at) - Date.parse(corrected), 30_000);
    if (chunkFirst) assert.equal(corrected, db.events.at(-1).created_at);

    await chunk(1_000, 1);
    assert.equal(row().started_at, corrected);
    await batch(0);
    assert.equal(row().started_at, corrected);
    assert.equal(row().duration_ms, 30_000);
    assert.equal(row().r2_date_prefix, initial.r2_date_prefix);
    assert.equal(Date.parse(row().expires_at) - Date.parse(row().last_seen_at), 86_400_000);
  }
});

test("chunk elapsed time defaults to zero and stays within the session cap", () => {
  const meta = { sessionId: "time_bounds", path: "/", deviceType: "mobile", viewportW: 390, viewportH: 844, seq: 0 };
  assert.equal(chunkMetaSchema.parse(meta).durationMs, 0);
  for (const durationMs of [-1, 1.5, Infinity, SESSION_REPLAY_LIMITS.maxSessionDurationMs + 1]) {
    assert.equal(chunkMetaSchema.safeParse({ ...meta, durationMs }).success, false);
  }
});

test("native timelines use matching platforms and an optional client key on both adapters", async () => {
  const db = createMockDb();
  const service = createReplayService({
    db, tablePrefix: "demo_", siteOrigin: "https://example.com",
    allowNativeClients: true, mobileClientKey: "example-client",
  });
  const next = createNextReplayHandlers(service);
  const express = createExpressReplayHandlers(service);
  for (const platform of ["ios", "android", "macos", "windows"]) {
    const headers = { "user-agent": "Example/1.0", "x-replay-platform": platform, "x-replay-client-key": "example-client" };
    const body = {
      sessionId: "native_" + platform, platform, path: "screen:Plans",
      deviceType: "desktop", viewportW: 1200, viewportH: 800,
      events: [{ kind: "screen_view", targetKey: "screen:Plans" }],
    };
    const check = async (h, data, expected) => {
      const request = new Request("https://example.com/replays/heatmap", {
        method: "POST", headers: h, body: JSON.stringify(data),
      });
      assert.equal((await next.handleHeatmapPost(request)).status, expected);
      const res = { status(code) { this.code = code; return this; }, json() {}, end() {} };
      await express.heatmapPost({ headers: h, body: data }, res);
      assert.equal(res.code, expected);
    };
    assert.equal(isAllowedReplayOrigin(headers, { allowedOrigins: [] }), false);
    await check(headers, body, 202);
    await check(headers, { ...body, platform: "web" }, 204);
    await check({ origin: "https://example.com", "user-agent": "Example/1.0" }, body, 204);
    await check({ ...headers, origin: "https://other.example" }, body, 204);
    await check({ ...headers, "x-replay-client-key": "incorrect" }, body, 204);
    assert.equal(db.events.filter((event) => event.platform === platform).length, 2);

    const meta = Buffer.from(JSON.stringify({ ...body, seq: 0 })).toString("base64url");
    const chunk = new Request("https://example.com/replays/chunk?m=" + meta, {
      method: "POST", headers, body: gzipSync("[]"),
    });
    assert.equal((await next.handleChunkPost(chunk)).status, 204);
  }
  assert.equal(db.events.length, 8);
  assert.equal(db.chunks.size, 0);
});
