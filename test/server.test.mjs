import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import {
  createExpressReplayHandlers,
  createNextReplayHandlers,
  createReplayService,
  extractApiKey,
  generatePostgresMigrationSql,
  isAllowedReplayOrigin,
  resolvePrivateReplayBucket,
  resolveTableNames,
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
        const nowIso = new Date().toISOString();
        const row = existing
          ? {
              ...existing,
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
              started_at: nowIso,
              last_seen_at: nowIso,
              expires_at: new Date(Date.now() + 86400000).toISOString(),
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
            created_at: new Date().toISOString(),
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
