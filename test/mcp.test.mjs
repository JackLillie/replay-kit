import test from "node:test";
import assert from "node:assert/strict";
import { createReplayService } from "../dist/server.mjs";
import {
  createExpressMcpHandler,
  createNextMcpHandler,
} from "../dist/mcp.mjs";

function makeService(mcpKey) {
  const sampleRow = {
    id: "id-1",
    session_id: "sess_mcp_001",
    path: "/",
    platform: "web",
    locale: "en",
    build_id: "web",
    variant: null,
    utm_source: "organic",
    utm_medium: null,
    utm_campaign: "launch",
    utm_content: null,
    utm_term: null,
    device_type: "mobile",
    in_app_browser: null,
    viewport_w: 390,
    viewport_h: 844,
    country: "US",
    duration_ms: 42000,
    max_scroll_pct: 80,
    click_count: 5,
    rage_click_count: 1,
    dead_click_count: 0,
    cta_clicked: true,
    cta_label: "Start",
    furthest_stage: "checkout",
    last_path: "/checkout",
    has_replay: false,
    chunk_count: 0,
    total_bytes: 0,
    storage_backend: "postgres",
    r2_date_prefix: "2026-12-06",
    started_at: new Date(Date.now() - 60000).toISOString(),
    last_seen_at: new Date().toISOString(),
  };

  const db = {
    async query(sql) {
      const s = sql.replace(/\s+/g, " ").trim();
      if (s.includes("SELECT count(*)::text AS total")) {
        return { rows: [{ total: "1" }] };
      }
      if (s.includes("SELECT DISTINCT utm_campaign")) {
        return { rows: [{ utm_campaign: "launch" }] };
      }
      if (s.includes("FROM mcp_heatmap_event") && s.includes("GROUP BY COALESCE")) {
        return {
          rows: [
            {
              target_key: '[data-track-id="start-btn"]',
              section_key: "hero",
              clicks: 5,
              rage_clicks: 1,
              dead_clicks: 0,
              avg_rel_x: 0.5,
              avg_rel_y: 0.5,
              avg_page_x_ratio: 0.5,
              avg_page_y: 400,
            },
          ],
        };
      }
      if (s.includes("FROM mcp_heatmap_event") && s.includes("GROUP BY section_key")) {
        return { rows: [{ section_key: "hero", sessions_reached: 1, avg_dwell_ms: 5000 }] };
      }
      if (s.includes("FROM mcp_heatmap_event")) {
        return {
          rows: [
            {
              id: "m1",
              kind: "milestone",
              target_key: "checkout_start",
              section_key: null,
              rel_x: null,
              rel_y: null,
              page_x_ratio: null,
              page_y: null,
              scroll_pct: null,
              dwell_ms: null,
              created_at: new Date().toISOString(),
            },
          ],
        };
      }
      return { rows: [sampleRow] };
    },
  };

  return createReplayService({
    db,
    tablePrefix: "mcp_",
    siteOrigin: "https://example.com",
    trackedPaths: ["/", "/checkout"],
    funnelStages: ["entry", "signup", "checkout", "paid"],
    mcpKey,
  });
}

test("Next MCP handler enforces fail-closed 503 / 401 and serves all 4 read-only tools", async () => {
  const unsetHandler = createNextMcpHandler(makeService(""));
  const res503 = await unsetHandler.POST(
    new Request("https://example.com/internal/replays-mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  );
  assert.equal(res503.status, 503);

  const handler = createNextMcpHandler(makeService("mcp-static-secret"), {
    serverName: "demo-replays",
  });

  const res401 = await handler.POST(
    new Request("https://example.com/internal/replays-mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    })
  );
  assert.equal(res401.status, 401);
  assert.equal(res401.headers.get("x-robots-tag"), "noindex, nofollow");

  // initialize
  const initRes = await handler.POST(
    new Request("https://example.com/internal/replays-mcp", {
      method: "POST",
      headers: { Authorization: "Bearer mcp-static-secret" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    })
  );
  assert.equal(initRes.status, 200);
  const initBody = await initRes.json();
  assert.equal(initBody.result.serverInfo.name, "demo-replays");

  // tools/list
  const listRes = await handler.POST(
    new Request("https://example.com/internal/replays-mcp", {
      method: "POST",
      headers: { "x-api-key": "mcp-static-secret" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    })
  );
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.deepEqual(
    listBody.result.tools.map((t) => t.name),
    ["funnel_overview", "heatmap_summary", "list_replays", "inspect_replay"]
  );

  // tools/call for all 4 tools
  for (const [name, args] of [
    ["funnel_overview", { days: 7 }],
    ["heatmap_summary", { path: "/", days: 7 }],
    ["list_replays", { days: 7 }],
    ["inspect_replay", { sessionId: "sess_mcp_001" }],
  ]) {
    const callRes = await handler.POST(
      new Request("https://example.com/internal/replays-mcp", {
        method: "POST",
        headers: { "x-api-key": "mcp-static-secret" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: name,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      })
    );
    assert.equal(callRes.status, 200);
    const body = await callRes.json();
    const parsed = JSON.parse(body.result.content[0].text);
    if (name === "inspect_replay") {
      assert.ok(parsed.narrative.includes("mobile visitor from US"));
      assert.equal(
        parsed.replayUrl,
        "https://example.com/internal/replays?session=sess_mcp_001"
      );
    }
    if (name === "funnel_overview") {
      assert.equal(parsed.totalSessions, 1);
    }
  }

  // Express MCP handler GET -> 405
  const expressMcp = createExpressMcpHandler(makeService("mcp-static-secret"));
  let status = 0;
  expressMcp.get(
    { headers: { "x-api-key": "mcp-static-secret" } },
    {
      setHeader() {},
      status(c) {
        status = c;
        return this;
      },
      json() {
        return this;
      },
      end() {},
    }
  );
  assert.equal(status, 405);
});

test("MCP handler enforces JSON-RPC 2.0 compliance, strict args, size caps, safe errors, and concurrency", async () => {
  const secret = "mcp-hardened-key";
  const handler = createNextMcpHandler(makeService(secret), {
    serverName: "hardened-mcp",
    maxResponseBytes: 1024,
  });

  const post = (body, headers = {}) =>
    handler.POST(
      new Request("https://example.com/internal/replays-mcp", {
        method: "POST",
        headers: { "x-api-key": secret, ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    );

  // Security headers present
  const pingRes = await post({ jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(pingRes.status, 200);
  assert.equal(pingRes.headers.get("x-content-type-options"), "nosniff");

  // Notification without id -> 202 empty body
  const notifRes = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notifRes.status, 202);
  assert.equal(await notifRes.text(), "");

  // Oversized request body -> 413
  const oversizedRes = await post("x".repeat(300 * 1024));
  assert.equal(oversizedRes.status, 413);

  // Oversized JSON-RPC batch (>20) -> 400 -32600
  const bigBatch = Array.from({ length: 21 }, (_, i) => ({
    jsonrpc: "2.0",
    id: i,
    method: "ping",
  }));
  const batchRes = await post(bigBatch);
  assert.equal(batchRes.status, 400);
  const batchJson = await batchRes.json();
  assert.equal(batchJson.error.code, -32600);

  // Invalid id type & invalid params type
  const badIdRes = await (await post({ jsonrpc: "2.0", id: { bad: 1 }, method: "ping" })).json();
  assert.equal(badIdRes.error.code, -32600);
  const badParamsRes = await (
    await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: "nope" })
  ).json();
  assert.equal(badParamsRes.error.code, -32602);

  // Strict schema rejects unexpected properties (matches additionalProperties: false)
  const extraArgRes = await (
    await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "funnel_overview", arguments: { days: 7, evilKey: true } },
    })
  ).json();
  assert.equal(extraArgRes.result.isError, true);

  const extraInspectRes = await (
    await post({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "inspect_replay",
        arguments: { sessionId: "sess_mcp_001", unexpected: 1 },
      },
    })
  ).json();
  assert.equal(extraInspectRes.result.isError, true);

  // Bounded output payload size truncates safely under maxResponseBytes (hard cap)
  const manyMarkersSvc = createReplayService({
    db: {
      async query(sql) {
        if (sql.includes("FROM big_heatmap_event")) {
          return {
            rows: Array.from({ length: 40 }, (_, i) => ({
              id: `m_${i}`,
              kind: "click",
              target_key: `[data-track-id="item-${i}-long-button-label-here"]`,
              section_key: "pricing",
              rel_x: 0.5,
              rel_y: 0.5,
              page_x_ratio: 0.5,
              page_y: 200 + i * 10,
              scroll_pct: null,
              dwell_ms: null,
              created_at: new Date().toISOString(),
            })),
          };
        }
        return {
          rows: [
            {
              id: "id-big",
              session_id: "sess_mcp_big1",
              path: "/",
              platform: "web",
              locale: "en",
              build_id: "web",
              variant: null,
              utm_source: null,
              utm_medium: null,
              utm_campaign: null,
              utm_content: null,
              utm_term: null,
              device_type: "desktop",
              in_app_browser: null,
              viewport_w: 1440,
              viewport_h: 900,
              country: "US",
              duration_ms: 42000,
              max_scroll_pct: 80,
              click_count: 40,
              rage_click_count: 0,
              dead_click_count: 0,
              cta_clicked: true,
              cta_label: "Start",
              furthest_stage: "checkout",
              last_path: "/checkout",
              has_replay: false,
              chunk_count: 0,
              total_bytes: 0,
              storage_backend: "postgres",
              r2_date_prefix: "2026-12-14",
              started_at: new Date(Date.now() - 60000).toISOString(),
              last_seen_at: new Date().toISOString(),
            },
          ],
        };
      },
    },
    tablePrefix: "big_",
    siteOrigin: "https://example.com",
    mcpKey: secret,
  });
  const cappedHandler = createNextMcpHandler(manyMarkersSvc, {
    maxResponseBytes: 1024,
  });
  const cappedRes = await (
    await cappedHandler.POST(
      new Request("https://example.com/internal/replays-mcp", {
        method: "POST",
        headers: { "x-api-key": secret },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: { name: "inspect_replay", arguments: { sessionId: "sess_mcp_big1" } },
        }),
      })
    )
  ).json();
  const cappedText = cappedRes.result.content[0].text;
  assert.ok(Buffer.byteLength(cappedText, "utf8") <= 1024);
  const cappedObj = JSON.parse(cappedText);
  assert.equal(cappedObj.truncated, true);

  // Throwing DB + throwing onError never leaks stack traces
  const failingSvc = createReplayService({
    db: {
      async query() {
        throw new Error("PG_SENSITIVE_PASSWORD_LEAK_AT_LINE_99");
      },
    },
    tablePrefix: "err_",
    siteOrigin: "https://example.com",
    mcpKey: secret,
  });
  const failingHandler = createNextMcpHandler(failingSvc, {
    onError() {
      throw new Error("logger crashed");
    },
  });
  const failRes = await failingHandler.POST(
    new Request("https://example.com/internal/replays-mcp", {
      method: "POST",
      headers: { "x-api-key": secret },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "funnel_overview", arguments: { days: 7 } },
      }),
    })
  );
  assert.equal(failRes.status, 200);
  const failText = await failRes.text();
  assert.ok(!failText.includes("PG_SENSITIVE_PASSWORD_LEAK"));
  assert.ok(!failText.includes("logger crashed"));
  assert.equal(JSON.parse(failText).error.code, -32603);

  // Concurrent stateless requests remain isolated
  const concurrent = await Promise.all(
    Array.from({ length: 20 }, (_, idx) =>
      post({ jsonrpc: "2.0", id: `req-${idx}`, method: "ping" }).then((r) => r.json())
    )
  );
  for (let i = 0; i < 20; i++) {
    assert.equal(concurrent[i].id, `req-${i}`);
    assert.deepEqual(concurrent[i].result, {});
  }
});
