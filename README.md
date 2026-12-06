# replay-kit

First-party anonymous session replays, click/tap/scroll heatmaps, React Native mobile funnel analytics, reusable internal dashboards, and a stateless key-authenticated MCP server.

## Subpath Exports

| Subpath | Runtime | Purpose |
| --- | --- | --- |
| `replay-kit/core` | Universal (Web, Node, RN) | Types, Zod schemas, PII redaction, bot/prefetch & synthetic click guards, funnel stage/path helpers |
| `replay-kit/server` | Node.js | Parameterized PostgreSQL DDL generator (`tablePrefix`), private Postgres `BYTEA` or dedicated private R2 storage (strictly refuses public buckets), 30-day retention sweeper, timing-safe static key auth, Next.js App Router & Express adapters |
| `replay-kit/mcp` | Node.js | Stateless Streamable HTTP MCP handler exposing `funnel_overview`, `heatmap_summary`, `list_replays`, and `inspect_replay` (static API key auth, no OAuth) |
| `replay-kit/web` | Browser (React) | Lightweight heatmap/click/scroll/rage-click/dead-click tracker, lazy-loaded `rrweb` + `fflate` gzipped chunks, consent gate, `blockClass`/`blockSelector`, `<FunnelReplayHost />` |
| `replay-kit/native` | React Native (iOS/Android) | Pure JS/TS screen tracking, normalized tap heatmaps, rage-tap & dead-tap detection, funnel milestones, app-state flush, PII redaction, and offline batching queue (zero native linking) |
| `replay-kit/ui` | Browser (React) | Self-styled `<InternalAdminShell />`, 3-pane `<ReplayDashboard />`, and live-iframe `<HeatmapDashboard />` |

## Installation (Docker & CI safe)

Install directly from a versioned GitHub Release tarball (no `git` binary or GitHub tokens required inside Alpine Dockerfiles or EAS builds):

```json
{
  "dependencies": {
    "replay-kit": "https://github.com/JackLillie/replay-kit/releases/download/v0.1.0/replay-kit-0.1.0.tgz",
    "zod": "^4.0.0"
  }
}
```

For web DOM recording and playback, also install the peer dependencies:

```bash
npm install rrweb fflate
```

## 1. PostgreSQL Schema (`tablePrefix`)

Generate an idempotent SQL migration with an app-specific table prefix (safe for shared databases):

```ts
import { generatePostgresMigrationSql } from "replay-kit/server";

const sql = generatePostgresMigrationSql({
  tablePrefix: "myapp_",
  grantWriteRoles: ["myapp_app"],
  grantReadonlyRoles: ["myapp_readonly"],
});
```

This creates:
- `myapp_session_replay` (anonymous ephemeral session UUID only — never stores `user_id`, email, or IP)
- `myapp_session_replay_chunk` (private gzipped `BYTEA` rrweb chunks, cascade-deleted with parent session)
- `myapp_heatmap_event` (element-anchored clicks/taps, rage/dead clicks, scroll depth, section dwell, navigation & funnel milestones)

## 2. Server Service + Next.js App Router

```ts
// lib/replays-server.ts
import { createReplayService, createNextReplayHandlers } from "replay-kit/server";
import { createNextMcpHandler } from "replay-kit/mcp";
import { pool } from "./db";

export const replayService = createReplayService({
  db: pool,
  tablePrefix: "myapp_",
  siteOrigin: process.env.NEXT_PUBLIC_SITE_URL || "https://example.com",
  allowedOrigins: ["https://example.com", "http://localhost:3000"],
  trackedPaths: ["/", "/pricing", "/signup"],
  funnelStages: ["entry", "engage", "signup", "paywall", "checkout", "paid"],
  allowNativeClients: true,
});

export const replayHandlers = createNextReplayHandlers(replayService, {
  authorizeAdmin: async () => Boolean(await getAdminSession()),
});

export const replayMcp = createNextMcpHandler(replayService, {
  serverName: "myapp-replays",
});
```

Mount Next.js route handlers:
- `app/api/replays/heatmap/route.ts` → `export const POST = replayHandlers.handleHeatmapPost;`
- `app/api/replays/chunk/route.ts` → `export const POST = replayHandlers.handleChunkPost;`
- `app/api/internal/replays/route.ts` → `export const GET = replayHandlers.handleListReplaysGet;`
- `app/api/internal/replays/[sessionId]/route.ts` → `GET` (`handleReplayDetailGet`) and `DELETE` (`handleReplayDelete`)
- `app/api/internal/heatmaps/route.ts` → `export const GET = replayHandlers.handleHeatmapSummaryGet;`
- `app/internal/replays-mcp/route.ts` → `export const POST = replayMcp.POST; export const GET = replayMcp.GET;`

Run the 30-day retention sweeper in a background worker (`await replayService.purgeExpiredReplays()` or `replayService.startRetentionSweeper()`).

## 3. Express Adapter

```ts
import express from "express";
import { createExpressReplayHandlers } from "replay-kit/server";
import { createExpressMcpHandler } from "replay-kit/mcp";

const handlers = createExpressReplayHandlers(replayService, {
  authorizeAdmin: async (req) => verifyAdminToken(req),
});
const mcp = createExpressMcpHandler(replayService);

// Mount BEFORE express.json() for raw gzip + text/plain beacons:
app.post("/api/replays/heatmap", express.text({ type: ["text/plain", "application/json"], limit: "128kb" }), handlers.heatmapPost);
app.post("/api/replays/chunk", express.raw({ type: ["application/octet-stream", "application/gzip", "text/plain"], limit: "260kb" }), handlers.chunkPost);

app.get("/api/internal/replays", handlers.listReplaysGet);
app.get("/api/internal/replays/:sessionId", handlers.replayDetailGet);
app.delete("/api/internal/replays/:sessionId", handlers.replayDelete);
app.get("/api/internal/heatmaps", handlers.heatmapSummaryGet);

app.post("/internal/replays-mcp", express.json(), mcp.post);
app.get("/internal/replays-mcp", mcp.get);
```

## 4. Web Capture (`replay-kit/web`)

```tsx
"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { createPathResolver } from "replay-kit/core";
import { FunnelReplayHost } from "replay-kit/web";

const resolvePath = createPathResolver({
  trackedPaths: ["/", "/pricing", "/signup"],
  prefixMap: { "/blog/": "/blog" },
});

export function AppReplayHost() {
  const pathname = usePathname() || "/";
  const search = useSearchParams()?.toString() || "";
  return (
    <FunnelReplayHost
      pathname={pathname}
      search={search}
      resolveTrackedPath={resolvePath}
      consentCheck={() => (window as any).analyticsAllowed === true}
      consentChangeEvent="site:consent-saved"
      maskAllInputs={true}
      blockSelector="[data-replay-block], .rr-block"
    />
  );
}
```

## 5. React Native iOS & Android (`replay-kit/native`)

```ts
import { AppState, Dimensions, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createNativeReplayClient } from "replay-kit/native";

export const mobileReplay = createNativeReplayClient({
  apiBaseUrl: "https://api.example.com/api/replays",
  platform: Platform.OS === "ios" ? "ios" : "android",
  buildId: "1.2.0",
  funnelStages: ["entry", "onboarding", "signup", "paywall", "checkout", "paid"],
  storage: AsyncStorage,
});

const { width, height } = Dimensions.get("window");
mobileReplay.startSession({ screen: "Home", viewportW: width, viewportH: height });
mobileReplay.trackScreen("Paywall", { stage: "paywall" });
mobileReplay.trackTap({ x: 180, y: 620, screenWidth: width, screenHeight: height, targetKey: "subscribe_cta", ctaLabel: "Start Trial" });
mobileReplay.trackMilestone("checkout_start", "checkout");

AppState.addEventListener("change", (state) => mobileReplay.handleAppStateChange(state));
```

## 6. Internal UI (`replay-kit/ui`)

Wrap `/internal/replays` and `/internal/heatmaps` with `<InternalAdminShell />`, `<ReplayDashboard />`, and `<HeatmapDashboard />` (and add `robots: { index: false, follow: false }` plus `Disallow: /internal/` in `robots.txt`).

## 7. MCP Client Configuration

Point any Streamable HTTP MCP client at `POST https://<your-domain>/internal/replays-mcp` with header:

```
Authorization: Bearer <INTERNAL_REPLAYS_MCP_KEY>
```
or
```
x-api-key: <INTERNAL_REPLAYS_MCP_KEY>
```

## Publishing New Releases

```bash
npm run test
npm pack
gh release create v0.x.y replay-kit-0.x.y.tgz --repo JackLillie/replay-kit
```
