// Exercise the actual Kotlin request against the TypeScript adapter in process.
// Run after both "gradle -p android test" and "npm run build".
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { heatmapBatchSchema } from "../dist/core.mjs";
import { createNextReplayHandlers, createReplayService } from "../dist/server.mjs";

const fixture = new URL("./build/ingest-request.json", import.meta.url);
const { url, headers, body } = JSON.parse(await readFile(fixture, "utf8"));
const batch = heatmapBatchSchema.parse(JSON.parse(body));
assert.equal(batch.platform, "android");
assert.equal(batch.path, "screen:Home");
assert.equal(batch.events.length, 8);
assert.ok(batch.events.every(({ tMs }) => Number.isInteger(tMs) && tMs <= batch.durationMs));

const service = createReplayService({
  siteOrigin: "https://example.com",
  allowNativeClients: true,
  mobileClientKey: "fixture-only",
  trackedPaths: ["screen:Home"],
  env: {},
  db: { async query() { return { rows: [], rowCount: 1 }; } },
});
const handlers = createNextReplayHandlers(service);
const response = await handlers.handleHeatmapPost(new Request(url, { method: "POST", headers, body }));
assert.equal(response.status, 202);
assert.equal((await response.json()).acceptedEvents, batch.events.length);
console.log("Android request accepted by the Replay Kit heatmap handler.");
