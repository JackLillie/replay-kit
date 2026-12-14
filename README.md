# replay-kit

Session replays and heatmaps in your own Postgres. No third-party script or analytics cluster. Ask your AI editor why users drop off.

![A recorded visit replays: the visitor types a promo code and clicks Apply five times. The rage click shows on the timeline, then on the heatmap, then in the MCP server's answer.](./assets/hero.gif)

- **First-party web capture (`replay-kit/web`)**: records clicks, rage clicks, dead clicks, scroll depth, section dwell, and funnel milestones on every visit, then lazily loads `rrweb` and `fflate` for sampled DOM replays without adding replay bytes to the initial bundle.
- **Postgres-backed storage (`replay-kit/server`)**: generates three prefixed PostgreSQL tables (`session_replay`, `session_replay_chunk`, `heatmap_event`) with gzipped `BYTEA` chunks, optional private Cloudflare R2/S3 offload, 30-day TTL purging, and Next.js App Router or Express handlers.
- **Dashboards for your internal admin (`replay-kit/ui`)**: `<ReplayDashboard />` lists sessions, plays the recording, and lays every click, rage click, dead click and funnel step on a timeline you can jump around. `<HeatmapDashboard />` draws the same events over the live page. Light and dark themes, one optional accent colour, no fonts or scripts fetched.
- **Stateless MCP server (`replay-kit/mcp`)**: exposes four read-only Streamable HTTP tools (`funnel_overview`, `heatmap_summary`, `list_replays`, `inspect_replay`) over static API key auth so Claude Code, Cursor, or Codex can inspect drop-offs directly.
- **React Native client (`replay-kit/native`)**: pure TypeScript screen tracking, normalized tap heatmaps, rage-tap detection, and an offline AsyncStorage queue with zero native module linking.

## Five-minute quickstart (Next.js App Router)

Install the package and the optional browser recording peer dependencies (`zod` is required by `replay-kit/core` and `replay-kit/server`):

```bash
npm install replay-kit rrweb fflate zod
```

### 1. Run the PostgreSQL migration

Generate and apply the idempotent migration once (supports a custom `tablePrefix` for shared databases):

```ts
import { generatePostgresMigrationSql } from "replay-kit/server";
import { pool } from "./lib/db";

const sql = generatePostgresMigrationSql({ tablePrefix: "myapp_" });
await pool.query(sql);
```

### 2. Create the service, route handlers, and MCP endpoint

```ts
// lib/replays-server.ts
import { createReplayService, createNextReplayHandlers } from "replay-kit/server";
import { createNextMcpHandler } from "replay-kit/mcp";
import { pool } from "./db";
import { getAdminSession } from "./auth";

export const replayService = createReplayService({
  db: pool,
  tablePrefix: "myapp_",
  siteOrigin: process.env.NEXT_PUBLIC_SITE_URL || "https://example.com",
  allowedOrigins: ["https://example.com", "http://localhost:3000"],
  trackedPaths: ["/", "/pricing", "/signup"],
  funnelStages: ["entry", "engage", "signup", "paywall", "checkout", "paid"],
});

export const replayHandlers = createNextReplayHandlers(replayService, {
  authorizeAdmin: async () => Boolean(await getAdminSession()),
});

export const replayMcp = createNextMcpHandler(replayService, {
  serverName: "myapp-replays",
});
```

### 3. Mount the route handlers

Wire six small route files in `app/`:

```ts
// app/api/replays/heatmap/route.ts
import { replayHandlers } from "@/lib/replays-server";
export const POST = replayHandlers.handleHeatmapPost;

// app/api/replays/chunk/route.ts
import { replayHandlers } from "@/lib/replays-server";
export const POST = replayHandlers.handleChunkPost;

// app/api/internal/replays/route.ts
import { replayHandlers } from "@/lib/replays-server";
export const GET = replayHandlers.handleListReplaysGet;

// app/api/internal/replays/[sessionId]/route.ts
import { replayHandlers } from "@/lib/replays-server";
export const GET = (req: Request, ctx: { params: Promise<{ sessionId: string }> }) =>
  ctx.params.then(({ sessionId }) => replayHandlers.handleReplayDetailGet(req, sessionId));
export const DELETE = (req: Request, ctx: { params: Promise<{ sessionId: string }> }) =>
  ctx.params.then(({ sessionId }) => replayHandlers.handleReplayDelete(req, sessionId));

// app/api/internal/heatmaps/route.ts
import { replayHandlers } from "@/lib/replays-server";
export const GET = replayHandlers.handleHeatmapSummaryGet;

// app/internal/replays-mcp/route.ts
import { replayMcp } from "@/lib/replays-server";
export const POST = replayMcp.POST;
export const GET = replayMcp.GET;
```

### 4. Add the client capture host

Mount `<FunnelReplayHost />` inside your root layout:

```tsx
// components/AppReplayHost.tsx
"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { createPathResolver } from "replay-kit/core";
import { FunnelReplayHost } from "replay-kit/web";

const resolvePath = createPathResolver({
  trackedPaths: ["/", "/pricing", "/signup"],
});

export function AppReplayHost() {
  const pathname = usePathname() || "/";
  const search = useSearchParams()?.toString() || "";
  return (
    <FunnelReplayHost
      pathname={pathname}
      search={search}
      resolveTrackedPath={resolvePath}
      maskAllInputs={true}
      blockSelector="[data-replay-block], .rr-block"
    />
  );
}
```

### 5. Mount the internal dashboards

```tsx
// app/internal/replays/page.tsx
"use client";
import { InternalAdminShell, ReplayDashboard } from "replay-kit/ui";

export default function ReplaysPage() {
  return (
    <InternalAdminShell trackedPaths={["/", "/pricing", "/signup"]}>
      <ReplayDashboard />
    </InternalAdminShell>
  );
}
```

Mount `<HeatmapDashboard />` the same way at `app/internal/heatmaps/page.tsx`, and block `/internal/` in `robots.txt` and page metadata (`robots: { index: false, follow: false }`).

### 6. Connect your AI editor to the MCP endpoint

Set `INTERNAL_REPLAYS_MCP_KEY` in your server environment, then point any Streamable HTTP MCP client at `POST https://<your-domain>/internal/replays-mcp`:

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

Ask your editor questions like "Show funnel drop-off over the last 7 days and inspect three sessions with rage clicks."

## What it looks like

A visitor hammers "Apply code". The red mark on the timeline is the rage click and the amber one is an earlier dead click. The grey box is a field marked `data-replay-block`, and the typed promo code is masked. Every time on the screen is on one clock: seconds since the visit started.

![Replay dashboard: session list, the recorded page, and a timeline with one red rage click](./assets/replay-dashboard.png)

The same page as a heatmap. Blue is clicks, red pins are rage clicks, amber pins are dead clicks, and the numbers match the "Most clicked" table:

![Heatmap dashboard: the checkout form with a red hotspot on the Apply code button](./assets/heatmap-dashboard.png)

### What your AI editor gets

This is the real response of `inspect_replay` for that session, from `createNextMcpHandler` (timeline shortened):

```json
{
  "narrative": "desktop visitor from GB landed on /plans.html (en), spent 14s, scrolled to 84%, made 9 click/tap(s) (1 rage, 1 dead), reached stage \"paywall\" and exited on /plans.html?utm_source=newsletter&utm_campaign=winter-packs.",
  "timeline": [
    {
      "at": "00:00",
      "kind": "navigation",
      "detail": "/plans.html?utm_source=newsletter&utm_campaign=winter-packs"
    },
    {
      "at": "00:03",
      "kind": "click",
      "detail": "hero choose plan"
    },
    {
      "at": "00:03",
      "kind": "milestone",
      "detail": "hero-button"
    },
    {
      "at": "00:05",
      "kind": "dead_click",
      "detail": "gpx v2 badge"
    },
    {
      "at": "00:10",
      "kind": "click",
      "detail": "apply promo"
    },
    {
      "at": "00:11",
      "kind": "rage_click",
      "detail": "apply promo"
    },
    {
      "at": "00:11",
      "kind": "click",
      "detail": "apply promo"
    },
    {
      "at": "00:11",
      "kind": "click",
      "detail": "apply promo"
    }
  ],
  "replayUrl": "https://cairntopo.example/internal/replays?session=1bca3b94ab56448ba60496a2602fa129"
}
```

## Privacy model

- **Anonymous session IDs only**: sessions use an ephemeral random ID in `sessionStorage` capped at 20 minutes. The schema has no `user_id`, email, or IP address columns.
- **Masking and blocking by default**: `maskAllInputs` defaults to `true` (all inputs mask to asterisks before compression), sensitive fields (`password`, `email`, `tel`, card/token names) are always masked, and subtrees matching `[data-replay-block]` or `.rr-block` are excluded from rrweb snapshots (the player shades `.rr-block` areas so they read as hidden, not broken) and click selector inspection.
- **Linear-time PII redaction**: `redactPiiText` scrubs emails (including URL-encoded `%40`), bearer/basic headers, JWTs, common secret key prefixes, SSNs, Luhn-valid card numbers, and phone numbers from URLs, UTM tags, CTA labels, and selectors.
- **Opt-out and bot filtering**: respects browser Global Privacy Control (`navigator.globalPrivacyControl`), supports a `consentCheck` predicate that stops recording and clears pending buffers immediately on withdrawal, and drops bots, prefetches, headless automation browsers, and synthetic `(0, 0)` click bursts.
- **Private storage and retention**: chunks stay in private Postgres `BYTEA` or a dedicated private R2 bucket (`resolvePrivateReplayBucket` refuses configured public bucket names). Rows expire after 30 days by default via `purgeExpiredReplays()`.

## Comparison

Every cell below links to the vendor's published documentation or license file.

| Capability | replay-kit | PostHog Session Replay | OpenReplay | Microsoft Clarity |
| --- | --- | --- | --- | --- |
| Storage and self-host stack | Your existing PostgreSQL (optional private R2/S3); no extra services | Cloud, or self-hosted Docker stack (ClickHouse, Kafka, ZooKeeper, Redis, PostgreSQL, MinIO); self-hosted is officially unsupported ([docs](https://posthog.com/docs/self-host)) | Cloud, or self-hosted Docker/Kubernetes stack (minimum 2 vCPUs, 8 GB RAM, 50 GB disk on x86) ([docs](https://docs.openreplay.com/en/deployment/deploy-docker/)) | Hosted on Microsoft Azure cloud only ([FAQ](https://learn.microsoft.com/en-us/clarity/faq)) |
| License | MIT ([LICENSE](./LICENSE)) | MIT Expat outside `ee/`; commercial license under `ee/LICENSE` ([LICENSE](https://github.com/PostHog/posthog/blob/master/LICENSE)) | AGPL v3 default, MIT in select directories, commercial under `ee/LICENSE` ([LICENSE](https://github.com/openreplay/openreplay/blob/main/LICENSE)) | Free proprietary service; `clarity-js` tracker is MIT ([FAQ](https://learn.microsoft.com/en-us/clarity/faq), [repo](https://github.com/microsoft/clarity)) |
| Data destination | First-party routes on your own origin and database | PostHog Cloud or your self-hosted PostHog host ([docs](https://posthog.com/docs/self-host)) | OpenReplay Cloud or your self-hosted OpenReplay instance ([docs](https://docs.openreplay.com/en/deployment/)) | Microsoft Azure via async Clarity script ([FAQ](https://learn.microsoft.com/en-us/clarity/faq)) |
| MCP server for AI editors | Built-in stateless Streamable HTTP handler (`replay-kit/mcp`) on your app with static API key auth | Hosted MCP endpoint at `mcp.posthog.com/mcp` ([docs](https://posthog.com/docs/model-context-protocol)) | Local `stdio` MCP app connecting to your OpenReplay instance ([docs](https://docs.openreplay.com/en/mcp/)) | Local `npx` MCP server `@microsoft/clarity-mcp-server` ([repo](https://github.com/microsoft/clarity-mcp-server)) |
| React Native | Pure TypeScript tap heatmaps, screen funnel, and offline queue; zero native linking (no native video replay) | Official `posthog-react-native` SDK with mobile session replay ([docs](https://posthog.com/docs/session-replay), [RN docs](https://posthog.com/docs/libraries/react-native)) | Official React Native SDK ([docs](https://docs.openreplay.com/en/rn-sdk/)) | Official `@microsoft/react-native-clarity` SDK (RN 0.64+; requires native build / EAS Build, no Expo Go) ([docs](https://learn.microsoft.com/en-us/clarity/mobile-sdk/react-native-sdk)) |

## Run the demo locally

The `demo/` directory contains a static browser demo running the real `replay-kit/web` recorder and `replay-kit/ui` dashboards against an in-browser store (no backend required):

```bash
npm install
npm run build
npm run build:demo
npx serve demo/dist
```

## Documentation

- [Full API and configuration reference](./docs/REFERENCE.md) (Express adapter, React Native SDK, R2 offload, retention sweeper, HTML data attributes, all MCP tools)
- [Changelog](./CHANGELOG.md)
- [MIT License](./LICENSE)
