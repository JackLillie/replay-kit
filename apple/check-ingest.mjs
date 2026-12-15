// Exercise both Swift request fixtures locally. See apple/README.md.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heatmapBatchSchema } from "../dist/core.mjs";
import { createNextReplayHandlers, createReplayService } from "../dist/server.mjs";

const directory = process.argv[2];
assert.ok(directory, "Pass the REPLAY_KIT_FIXTURES directory used by swift test");

const service = createReplayService({
  siteOrigin: "https://example.invalid",
  allowNativeClients: true,
  mobileClientKey: "public-test",
  trackedPaths: ["screen:Start_Here"],
  env: {},
  db: { async query() { return { rows: [], rowCount: 1 }; } },
});
const handlers = createNextReplayHandlers(service);

for (const platform of ["ios", "macos"]) {
  const file = join(directory, `${platform}.json`);
  const { url, method, headers, body } = JSON.parse(await readFile(file, "utf8"));
  const request = new Request(url, { method, headers, body });
  assert.equal(request.method, "POST");
  assert.equal(new URL(url).pathname, "/api/replays/heatmap");
  assert.equal(request.headers.get("x-replay-platform"), platform);
  const batch = heatmapBatchSchema.parse(JSON.parse(body));
  assert.equal(batch.platform, platform);
  assert.equal(batch.lastPath, "screen:Plans");
  assert.deepEqual(batch.events.map((event) => event.tMs), [0, 250, 350, 350, 1250, 1250, 1250]);

  const withoutKey = request.clone();
  withoutKey.headers.delete("x-replay-client-key");
  assert.equal((await handlers.handleHeatmapPost(withoutKey)).status, 204);
  const response = await handlers.handleHeatmapPost(request);
  assert.equal(response.status, 202);
  assert.equal((await response.json()).acceptedEvents, batch.events.length);
  console.log(`Swift ${platform} request accepted by the heatmap handler.`);
}
