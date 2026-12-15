# replay-kit Reference

Detailed configuration reference for all six subpaths of `replay-kit`.

## Subpath Exports

| Subpath | Runtime | Contents |
| --- | --- | --- |
| `replay-kit/core` | Universal (Web, Node, React Native) | Types, Zod schemas, PII redaction (`redactPiiText`, `sanitizeReplayUrl`), bot/prefetch/synthetic-click guards, funnel stage and path helpers (`createPathResolver`, `stripLocalePrefix`, `maxFunnelStage`) |
| `replay-kit/server` | Node.js | Parameterized PostgreSQL DDL generator (`generatePostgresMigrationSql`), `createReplayService`, Postgres `BYTEA` or dedicated private R2 chunk storage, retention sweeper, timing-safe API key verification, Next.js App Router and Express adapters |
| `replay-kit/mcp` | Node.js | Stateless Streamable HTTP MCP handlers (`createNextMcpHandler`, `createExpressMcpHandler`, `handleMcpJsonRpcMessage`) with four read-only tools |
| `replay-kit/web` | Browser (React) | `<FunnelReplayHost />`, `markReplayMilestone`, `startReplayRecorder`, element selector and PII masking utilities, transport with beacon trimming and circuit breaker |
| `replay-kit/native` | React Native and compatible JS runtimes | `createNativeReplayClient` for pure TypeScript screen tracking, normalized tap heatmaps, rage-tap/dead-tap detection, funnel milestones, and offline retry queue |
| `replay-kit/ui` | Browser (React) | Self-styled `<InternalAdminShell />`, `<ReplayDashboard />` (session list, player, event timeline), and live-iframe `<HeatmapDashboard />` |

## PostgreSQL Schema and Migrations

`generatePostgresMigrationSql(options)` returns an idempotent SQL migration that creates three tables and their indexes:

- `<prefix>session_replay`: session metadata, viewport, funnel stage, aggregate click/rage/dead/scroll counters, storage backend, and expiry timestamp. Keep identifiers out of custom event fields and URLs.
- `<prefix>session_replay_chunk`: gzipped `BYTEA` rrweb event chunks when using Postgres storage (`ON DELETE CASCADE` from `<prefix>session_replay`).
- `<prefix>heatmap_event`: element-anchored clicks/taps, rage/dead clicks, scroll depth, section dwell, navigation events, and funnel milestones.

```ts
import { generatePostgresMigrationSql } from "replay-kit/server";

const sql = generatePostgresMigrationSql({
  tablePrefix: "myapp_",
  schema: "public",
  grantWriteRoles: ["myapp_app"],
  grantReadonlyRoles: ["myapp_readonly"],
  enableRls: false,
});
```

### Retention Sweeper

Sessions and heatmap events expire automatically based on `retentionDays` (default `30`). Purge expired rows in batches (deleting R2 objects before deleting Postgres rows) using either a cron job or an in-process timer:

```ts
// One-shot batch purge (suitable for cron)
await replayService.purgeExpiredReplays({
  sessionBatchSize: 500,
  heatmapBatchSize: 5000,
  maxBatches: 10,
});

// Or long-lived background sweeper
const sweeper = replayService.startRetentionSweeper({
  intervalMs: 6 * 60 * 60 * 1000,
  initialDelayMs: 60_000,
});
```

## Server Service Configuration

```ts
import { createReplayService } from "replay-kit/server";

export const replayService = createReplayService({
  db: pool,
  tablePrefix: "myapp_",
  siteOrigin: "https://example.com",
  allowedOrigins: ["https://example.com", "http://localhost:3000"],
  trackedPaths: ["/", "/pricing", "screen:Home", "screen:Paywall"],
  funnelStages: ["entry", "engage", "signup", "paywall", "checkout", "paid"],
  retentionDays: 30,
  allowNativeClients: true,
  mobileClientKey: process.env.REPLAY_MOBILE_CLIENT_KEY,
  mcpKeyEnvVar: "INTERNAL_REPLAYS_MCP_KEY",
});
```

### Optional Private Cloudflare R2 / S3 Storage

By default, gzipped rrweb chunks are stored in `<prefix>session_replay_chunk` (`BYTEA`). To offload chunks to a dedicated private R2/S3 bucket, pass `r2` config (or set `R2_REPLAY_BUCKET_NAME`, `R2_REPLAY_ENDPOINT`, `R2_REPLAY_ACCESS_KEY_ID`, `R2_REPLAY_SECRET_ACCESS_KEY`) and install `@aws-sdk/client-s3`.

`resolvePrivateReplayBucket` refuses any bucket listed in `r2.publicBucketNames`, `R2_BUCKET_NAME`, `R2_PUBLIC_BUCKET_NAME`, or `PUBLIC_BUCKET_NAME` (case-insensitive) and validates every chunk key against path traversal.

## Express Adapter

Mount raw and text body parsers before `express.json()` so gzip chunks and `navigator.sendBeacon` `text/plain` batches are preserved:

```ts
import express from "express";
import { createExpressReplayHandlers } from "replay-kit/server";
import { createExpressMcpHandler } from "replay-kit/mcp";

const handlers = createExpressReplayHandlers(replayService, {
  authorizeAdmin: async (req) => verifyAdminToken(req),
});
const mcp = createExpressMcpHandler(replayService, {
  serverName: "myapp-replays",
});

app.post(
  "/api/replays/heatmap",
  express.text({ type: ["text/plain", "application/json"], limit: "128kb" }),
  handlers.heatmapPost
);
app.post(
  "/api/replays/chunk",
  express.raw({
    type: ["application/octet-stream", "application/gzip", "text/plain"],
    limit: "260kb",
  }),
  handlers.chunkPost
);

app.get("/api/internal/replays", handlers.listReplaysGet);
app.get("/api/internal/replays/:sessionId", handlers.replayDetailGet);
app.delete("/api/internal/replays/:sessionId", handlers.replayDelete);
app.get("/api/internal/heatmaps", handlers.heatmapSummaryGet);

app.post("/internal/replays-mcp", express.json(), mcp.post);
app.get("/internal/replays-mcp", mcp.get);
```

## Web Capture (`replay-kit/web`)

`<FunnelReplayHost />` runs two tiers:
1. Tier 1 tracks clicks, rage clicks (3 clicks within 1 second and 30 px), dead clicks (clicks on non-interactive elements), scroll depth, section dwell (`[data-section]`), and funnel milestones.
2. Tier 2 lazily imports `rrweb` and `fflate` after a 1.2 second delay for sampled, consented visits so zero replay bytes ship in the initial bundle.

```tsx
"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { createPathResolver } from "replay-kit/core";
import { FunnelReplayHost, markReplayMilestone } from "replay-kit/web";

const resolvePath = createPathResolver({
  trackedPaths: ["/", "/pricing", "/signup"],
  prefixMap: { "/blog/": "/blog" },
  locales: ["en", "es", "fr"],
});

export function AppReplayHost() {
  const pathname = usePathname() || "/";
  const search = useSearchParams()?.toString() || "";
  return (
    <FunnelReplayHost
      pathname={pathname}
      search={search}
      resolveTrackedPath={resolvePath}
      sampleRate={0.5}
      capturePaths={["/", "/pricing"]}
      locales={["en", "es", "fr"]}
      consentCheck={() => localStorage.getItem("replay-enabled") === "yes"}
      consentChangeEvent="site:consent-saved"
      maskAllInputs={true}
      blockSelector="[data-replay-block], .rr-block"
    />
  );
}

// Advance funnel stage from any client handler
markReplayMilestone("checkout_start", "checkout");
```

### Restricting routes

`resolveTrackedPath` decides where a visit may start. It does not restrict later navigation. Set `capturePaths` to an exact list of public pages to restrict both tiers throughout a visit. The check strips configured locale prefixes and rejects query strings, fragments and unlisted paths. An empty list disables capture. Pass the current pathname and search on every client-side navigation. For a transition that can show private content before its URL changes, set `enabled={false}` before rendering that content and mark private subtrees with `data-replay-block`.

Keep the same preference across all capture components. Notify the host via `consentChangeEvent` whenever the user changes it. A disabled sample rate affects DOM playback only. For counts without a visit timeline, disable both tiers and tally server operations separately.

### HTML Data Attributes

- `data-track-id="plan-pro"`: stable selector key for heatmap click clustering and MCP reports.
- `data-track-cta="true"`: marks an element as a primary CTA regardless of button text.
- `data-section="pricing"`: tracks viewport reach and dwell time via `IntersectionObserver`.
- `data-replay-block` or `.rr-block`: excludes the element subtree from rrweb DOM snapshots and ignores clicks inside it.
- `data-replay-mask` or `.rr-mask`: masks text content in rrweb snapshots.

## Native clients

Choose the [Swift package](../apple/README.md) for iOS or macOS, the [Kotlin library](../android/README.md) for Android, or the TypeScript client below for React Native. The TypeScript option also accepts `windows` in a compatible JS runtime. There is no separate Windows binary.

1. Set `allowNativeClients: true` on the server and add each possible entry screen, such as `screen:Home`, to `trackedPaths`. Keep `allowUnlistedPaths: false`. The optional `mobileClientKey` is a public application label. Never embed an admin or MCP key.
2. Send heatmap JSON to `/api/replays/heatmap`. Set `x-replay-platform` to the same value as the body’s `platform`. The supported values are `ios`, `android`, `macos` and `windows`. When configured, `x-replay-client-key` must match too. Native clients can omit Origin. Browser origins must match the server allow-list. Only web clients can send DOM chunks.
3. Use a fixed vocabulary for screens, actions and milestones. Keep account data, typed text, file names, URLs and identifiers out of every field. In the dashboard, select a platform and turn off the recordings-only filter. A native visit shows an event timeline. Heatmaps group visits by entry screen.
4. Verify a synthetic request returns 202 and inspect its stored markers. A 204 can indicate discarded input. Schedule retention and restrict access to internal routes, including MCP.

Build the server from this revision for desktop support and stricter platform validation. Run `npm ci && npm run build && npm pack` and install the resulting archive in the consuming app. The npm 0.2.0 server supports iOS and Android.

## React Native (`replay-kit/native`)

Pure TypeScript client with zero native-module linking (works in Expo managed workflow and bare React Native):

```ts
import { AppState, Dimensions, Platform } from "react-native";
import { playbackAllowed } from "./preferences";
import { createNativeReplayClient } from "replay-kit/native";

export const mobileReplay = createNativeReplayClient({
  apiBaseUrl: "https://api.example.com/api/replays",
  platform: Platform.OS === "ios" ? "ios" : "android",
  buildId: "1.2.0",
  clientKey: process.env.EXPO_PUBLIC_REPLAY_CLIENT_KEY,
  funnelStages: ["entry", "onboarding", "signup", "paywall", "checkout", "paid"],
  consentCheck: playbackAllowed,
});

const { width, height } = Dimensions.get("window");
mobileReplay.startSession({ screen: "Home", viewportW: width, viewportH: height });
mobileReplay.trackScreen("Paywall", { stage: "paywall" });
mobileReplay.trackTap({
  x: 180,
  y: 620,
  screenWidth: width,
  screenHeight: height,
  targetKey: "subscribe_cta",
  ctaLabel: "start-trial",
});
mobileReplay.trackMilestone("checkout_start", "checkout");

AppState.addEventListener("change", (state) => {
  mobileReplay.handleAppStateChange(state);
});
```

Call `await mobileReplay.revokeConsent()` on withdrawal. It stops the timer, cancels in-flight delivery where supported and clears pending events and any optional persisted retry queue. Wait for cleanup and create a new client on a later grant. Already delivered data stays subject to your retention policy. Pass an AsyncStorage-compatible `storage` only if offline persistence is appropriate. Without it, retries stay in memory.

## Internal Dashboards (`replay-kit/ui`)

Wrap `/internal/replays` and `/internal/heatmaps` with `<InternalAdminShell />`, `<ReplayDashboard />`, and `<HeatmapDashboard />`. `<InternalAdminShell />` takes `theme="light" | "dark"` (light by default) and an optional `accentColor` for the playhead and the primary button; without it the accent is the text colour. Add `robots: { index: false, follow: false }` on the internal layout and `Disallow: /internal/` in `robots.txt`.

All internal API responses also send `X-Robots-Tag: noindex, nofollow`, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`.

## MCP Endpoint (`replay-kit/mcp`)

Stateless Streamable HTTP JSON-RPC 2.0 endpoint authenticated via static API key (`Authorization: Bearer <key>` or `x-api-key`). Fails closed with HTTP 503 when the key env var is unset and HTTP 401 on missing or invalid keys.

### Read-Only Tools

| Tool | Inputs | Output |
| --- | --- | --- |
| `funnel_overview` | `path`, `days` (1 to 30), `deviceType`, `platform`, `utmCampaign`, `inAppOnly` | Session counts, bounce/CTA/rage/dead rates, median duration and scroll, stage-by-stage drop-off, per-path breakdown, and dashboard URLs |
| `heatmap_summary` | `path`, `viewportBucket`, `platform`, `utmCampaign`, `days` | Scroll depth bands, top clicked elements with rage/dead counts and click share, section reach/dwell, and heatmap URL |
| `list_replays` | `path`, `deviceType`, `platform`, `utmCampaign`, `stage` (including `dropped_at_<stage>`), `rageOnly`, `hasReplayOnly`, `inAppOnly`, `days`, `sort`, `limit`, `offset` | Matching anonymous sessions with clickable `replayUrl` links |
| `inspect_replay` | `sessionId` | Plain-English narrative summary, chronological timeline of navigations, clicks, rage/dead clicks, sections, milestones, and idle gaps, plus `replayUrl` and `heatmapUrl` |

### Client Configuration

Point any Streamable HTTP MCP client at `POST https://<your-domain>/internal/replays-mcp` with header `Authorization: Bearer <INTERNAL_REPLAYS_MCP_KEY>` or `x-api-key: <INTERNAL_REPLAYS_MCP_KEY>`.

Example `.mcp.json` / Claude Code / Cursor config:

```json
{
  "mcpServers": {
    "replays": {
      "type": "http",
      "url": "https://example.com/internal/replays-mcp",
      "headers": {
        "Authorization": "Bearer ${INTERNAL_REPLAYS_MCP_KEY}"
      }
    }
  }
}
```
