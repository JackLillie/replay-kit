import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildStageFilterOptions,
  formatDuration,
  formatRelativeAge,
  stageBadgeTone,
  InternalAdminShell,
  ReplayDashboard,
  HeatmapDashboard,
} from "../dist/ui.mjs";
import {
  FunnelReplayHost,
  extractUtmTags,
  markReplayMilestone,
  subscribeReplayMilestones,
} from "../dist/web.mjs";

test("web and ui entry bundles carry 'use client' directive for React Server Components", () => {
  const distDir = path.resolve(import.meta.dirname, "../dist");
  for (const file of ["web.mjs", "web.cjs", "ui.mjs", "ui.cjs"]) {
    const content = fs.readFileSync(path.join(distDir, file), "utf8");
    assert.ok(
      content.startsWith('"use client";'),
      `${file} must start with "use client";`
    );
  }
});

test("web exports and milestone pub/sub work cleanly", () => {
  assert.equal(typeof FunnelReplayHost, "function");
  const utm = extractUtmTags("?utm_source=x&utm_campaign=fall&foo=bar");
  assert.equal(utm.utmSource, "x");
  assert.equal(utm.utmCampaign, "fall");
  assert.equal(utm.utmMedium, null);

  const received = [];
  const unsub = subscribeReplayMilestones((name, stage) => {
    received.push({ name, stage });
  });
  markReplayMilestone("checkout_start", "checkout");
  unsub();
  assert.deepEqual(received, [{ name: "checkout_start", stage: "checkout" }]);
});

test("ui components and formatting helpers work cleanly", () => {
  assert.equal(typeof InternalAdminShell, "function");
  assert.equal(typeof ReplayDashboard, "function");
  assert.equal(typeof HeatmapDashboard, "function");
  assert.equal(formatDuration(125_000), "2:05");
  assert.equal(
    formatRelativeAge(new Date(Date.now() - 180_000).toISOString()),
    "3m ago"
  );
  assert.equal(stageBadgeTone("paid"), "rk-badge-emerald");
  assert.equal(stageBadgeTone("entry"), "rk-badge-slate");

  const opts = buildStageFilterOptions(["entry", "chat", "signup", "paid"]);
  assert.ok(opts.some((o) => o.value === "dropped_after_entry"));
  assert.ok(opts.some((o) => o.value === "dropped_at_chat"));
  assert.ok(opts.some((o) => o.value === "dropped_at_signup"));
});
