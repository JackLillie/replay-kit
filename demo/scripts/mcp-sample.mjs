// Real output of the real MCP handler for one demo session. The database is a stub that
// answers the two queries inspect_replay makes, from demo/seed/seed-sessions.json.
// Usage: node mcp-sample.mjs > mcp-inspect-replay.json
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { REPO } from "./lib.mjs";
const { createReplayService } = await import(pathToFileURL(path.join(REPO, "dist/server.mjs")));
const { createNextMcpHandler } = await import(pathToFileURL(path.join(REPO, "dist/mcp.mjs")));
const seeds = JSON.parse(fs.readFileSync(path.join(REPO, "demo/seed/seed-sessions.json"), "utf8"));
const b = seeds[0];
const snake = (k) => k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
const sessionRow = Object.fromEntries(Object.entries(b.session).map(([k, v]) => [snake(k), v]));
sessionRow.has_replay = false; // the stub serves events and markers, not rrweb chunks
const markerRows = b.markers.map((m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [snake(k), v])));
const db = {
  async query(sql) {
    const s = sql.replace(/\s+/g, " ");
    if (s.includes("FROM demo_session_replay WHERE session_id")) return { rows: [sessionRow], rowCount: 1 };
    if (s.includes("FROM demo_heatmap_event") && s.includes("ORDER BY created_at ASC")) return { rows: markerRows, rowCount: markerRows.length };
    return { rows: [], rowCount: 0 };
  },
};
const KEY = "demo-key-not-a-secret-0123456789abcdef";
const service = createReplayService({
  db, tablePrefix: "demo_", siteOrigin: "https://cairntopo.example", allowedOrigins: ["https://cairntopo.example"],
  trackedPaths: ["/plans.html"], funnelStages: ["entry", "engage", "paywall", "checkout", "paid"], mcpKey: KEY,
});
const mcp = createNextMcpHandler(service, { serverName: "cairntopo-replays" });
const res = await mcp.POST(new Request("https://cairntopo.example/internal/replays-mcp", {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${KEY}`, "x-api-key": KEY },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect_replay", arguments: { sessionId: b.session.sessionId } } }),
}));
const text = await res.text();
let payload;
try { payload = JSON.parse(text); } catch { payload = JSON.parse(text.split("\n").find((l) => l.startsWith("data:")).slice(5)); }
if (!payload.result) { console.error("status", res.status, text.slice(0, 400)); process.exit(1); }
process.stdout.write(payload.result.content[0].text + "\n");
