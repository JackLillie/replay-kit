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
