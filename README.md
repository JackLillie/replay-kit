# replay-kit

Session replays and heatmaps in your own Postgres. No third-party script. Ask your AI editor why users drop off.

![The replay screen plays a recorded visit: the visitor clicks a tag that does nothing, types a promo code and clicks Apply five times. The screen pauses on the rage click, then shows the same page as a heatmap and the MCP server's answer about that visit.](./assets/hero.gif)

One recorded visit to the demo shop, played back: a click on a tag that does nothing, a promo code that is refused, five clicks on Apply. Then the same page as a heatmap, and what the MCP server tells your AI editor about that visit.

**[Try the demo in your browser](https://jacklillie.github.io/replay-kit/).** Use the sample shop, then watch your own visit as a replay and a heatmap. It runs entirely in the tab and sends nothing anywhere.

What you install:

- `replay-kit/web` records clicks, rage clicks, dead clicks, scroll depth and funnel steps on eligible visits, plus a DOM replay for the share of visits you choose. The replay code loads only for those visits.
- `replay-kit/server` keeps it all in three tables in your own Postgres. Replay chunks can go to a private R2 or S3 bucket instead, and a [scheduled purge](./docs/REFERENCE.md#retention-sweeper) removes expired visits after 30 days by default.
- `replay-kit/ui` gives you two dashboards to mount in your internal admin: one replays a visit beside a timeline of everything the visitor did, the other draws those events over the live page.
- `replay-kit/mcp` is a read-only MCP endpoint with four tools (`funnel_overview`, `heatmap_summary`, `list_replays`, `inspect_replay`), so Claude Code, Cursor or Codex can ask what happened.
- `replay-kit/native` does the same for React Native screens and taps, with an offline queue and no native code.

## Choose a client

| App | Start here | What you can inspect |
| --- | --- | --- |
| Next.js or React | [Web capture](./docs/REFERENCE.md#web-capture-replay-kitweb) | Clicks, scrolling and sampled DOM playback |
| React Native or Expo | [TypeScript](./docs/REFERENCE.md#react-native-replay-kitnative) | Screens, taps, scroll depth and milestones |
| iOS and macOS | [Swift package](./apple/README.md) | Events reported from SwiftUI, UIKit or AppKit |
| Android | [Kotlin library](./android/README.md) | Events reported from Views or Compose |

Native clients send only interactions you instrument. They never record screen video, inspect views or read text fields. Use fixed screen and control names. Enable native ingestion on the [server](./docs/REFERENCE.md#native-clients) and include each entry screen in its tracked paths.

The Swift and Kotlin clients are available from this repository. The desktop platform filters, strict web path list and TypeScript revocation method require a build from the current source. The published npm package at 0.2.0 supports iOS and Android ingestion.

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
  trackedPaths: ["/", "/pricing"],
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

Mount `<FunnelReplayHost />` inside a Suspense boundary in your root layout. The example assumes a separate replay preference. Save `"yes"` only after opt-in, remove the key on withdrawal and dispatch `site:replay-changed` after either action. The predicate stays false when the preference is missing or storage is unavailable.

```tsx
// components/AppReplayHost.tsx
"use client";
import { usePathname, useSearchParams } from "next/navigation";
import { createPathResolver } from "replay-kit/core";
import { FunnelReplayHost } from "replay-kit/web";

const resolvePath = createPathResolver({
  trackedPaths: ["/", "/pricing"],
});

export function AppReplayHost() {
  const pathname = usePathname() || "/";
  const search = useSearchParams()?.toString() || "";
  return (
    <FunnelReplayHost
      pathname={pathname}
      search={search}
      resolveTrackedPath={resolvePath}
      enabled={["/", "/pricing"].includes(pathname) && !search}
      consentCheck={() => localStorage.getItem("replay-enabled") === "yes"}
      consentChangeEvent="site:replay-changed"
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
    <InternalAdminShell trackedPaths={["/", "/pricing"]}>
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

This is the real response of `inspect_replay` for that session, from `createNextMcpHandler` (the timeline here keeps the clicks and funnel steps and leaves out page and section views):

```json
{
  "narrative": "desktop visitor from GB landed on /plans.html (en), spent 14s, scrolled to 80%, made 9 click/tap(s) (1 rage, 1 dead), reached stage \"paywall\" and exited on /plans.html?utm_source=newsletter&utm_campaign=winter-packs.",
  "timeline": [
    {"at": "00:03", "kind": "click", "detail": "hero-choose-plan"},
    {"at": "00:03", "kind": "milestone", "detail": "hero-button"},
    {"at": "00:05", "kind": "dead_click", "detail": "gpx-v2-badge"},
    {"at": "00:07", "kind": "click", "detail": "plan-day-hiker"},
    {"at": "00:07", "kind": "milestone", "detail": "plan-chosen"},
    {"at": "00:08", "kind": "click", "detail": "promo-input"},
    {"at": "00:10", "kind": "click", "detail": "apply-promo"},
    {"at": "00:10", "kind": "click", "detail": "apply-promo"},
    {"at": "00:11", "kind": "rage_click", "detail": "apply-promo"},
    {"at": "00:11", "kind": "click", "detail": "apply-promo"},
    {"at": "00:11", "kind": "click", "detail": "apply-promo"}
  ],
  "replayUrl": "https://cairntopo.example/internal/replays?session=ed320b393e3a4e37a013f09985e012f1"
}
```

## Privacy model

- **Session identity.** A random ID links events within a visit. Removing names cannot guarantee anonymity. URLs, page text and interaction sequences can still identify people. Keep playback off until permission is established and exclude sensitive screens.
- **Aggregate counts.** To measure request totals without individual timelines, leave the capture host unmounted and count approved operations on the server. Setting `sampleRate={0}` still collects individual heatmap events.
- **Masking and blocking by default**: `maskAllInputs` defaults to `true` (all inputs mask to asterisks before compression), sensitive fields (`password`, `email`, `tel`, card/token names) are always masked, and subtrees matching `[data-replay-block]` or `.rr-block` are excluded from rrweb snapshots (the player shades `.rr-block` areas so they read as hidden, not broken) and click selector inspection.
- **Linear-time PII redaction**: `redactPiiText` scrubs emails (including URL-encoded `%40`), bearer/basic headers, JWTs, common secret key prefixes, SSNs, Luhn-valid card numbers, and phone numbers from URLs, UTM tags, CTA labels, and selectors.
- **Opt-out and bot filtering**: respects browser Global Privacy Control (`navigator.globalPrivacyControl`), supports a `consentCheck` predicate that stops recording and clears pending buffers immediately on withdrawal, and drops bots, prefetches, headless automation browsers, and synthetic `(0, 0)` click bursts.
- **Private storage and retention**: chunks stay in private Postgres `BYTEA` or a dedicated private R2 bucket (`resolvePrivateReplayBucket` refuses configured public bucket names). Rows expire after 30 days by default via `purgeExpiredReplays()`.

## Comparison

Every cell below links to the vendor's published documentation or license file (checked 15 December 2026).

| Capability | replay-kit | PostHog Session Replay | OpenReplay | Microsoft Clarity |
| --- | --- | --- | --- | --- |
| Storage and self-host stack | Your existing PostgreSQL (optional private R2/S3); no extra services | Cloud, or self-hosted Docker stack (ClickHouse, Kafka, ZooKeeper, Redis, PostgreSQL, MinIO); self-hosted is officially unsupported ([docs](https://posthog.com/docs/self-host)) | Cloud, or self-hosted Docker/Kubernetes stack (minimum 2 vCPUs, 8 GB RAM, 50 GB disk on x86) ([docs](https://docs.openreplay.com/en/deployment/deploy-docker/)) | Hosted by Microsoft; data is stored in Microsoft Azure ([FAQ](https://learn.microsoft.com/en-us/clarity/faq)) |
| License | MIT ([LICENSE](./LICENSE)) | MIT Expat outside `ee/`; the PostHog Enterprise license under `ee/LICENSE` ([LICENSE](https://github.com/PostHog/posthog/blob/master/LICENSE)) | AGPL v3 default, MIT in select directories, the OpenReplay Enterprise license under `ee/` ([LICENSE](https://github.com/openreplay/openreplay/blob/main/LICENSE)) | Free hosted service; the `clarity-js` tracker is MIT ([FAQ](https://learn.microsoft.com/en-us/clarity/faq), [repo](https://github.com/microsoft/clarity)) |
| Data destination | First-party routes on your own origin and database | PostHog Cloud or your self-hosted PostHog host ([docs](https://posthog.com/docs/self-host)) | OpenReplay Cloud or your self-hosted OpenReplay instance ([docs](https://docs.openreplay.com/en/deployment/)) | Microsoft Azure via async Clarity script ([FAQ](https://learn.microsoft.com/en-us/clarity/faq)) |
| MCP server for AI editors | Built-in stateless Streamable HTTP handler (`replay-kit/mcp`) on your app with static API key auth | Hosted MCP endpoint at `mcp.posthog.com/mcp` ([docs](https://posthog.com/docs/model-context-protocol)) | Local `stdio` MCP app connecting to your OpenReplay instance ([docs](https://docs.openreplay.com/en/mcp/)) | Local `npx` MCP server `@microsoft/clarity-mcp-server` ([repo](https://github.com/microsoft/clarity-mcp-server)) |
| React Native | Pure TypeScript tap heatmaps, screen funnel, and offline queue; zero native linking (no native video replay) | Official `posthog-react-native` SDK with mobile session replay ([docs](https://posthog.com/docs/session-replay), [RN docs](https://posthog.com/docs/libraries/react-native)) | Official React Native SDK ([docs](https://docs.openreplay.com/en/rn-sdk/)) | Official `@microsoft/react-native-clarity` SDK (RN 0.64+; requires native build / EAS Build, no Expo Go) ([docs](https://learn.microsoft.com/en-us/clarity/mobile-sdk/react-native-sdk)) |

## Run the demo locally

The demo is hosted at https://jacklillie.github.io/replay-kit/. Its source is the `demo/` directory: a static page running the real `replay-kit/web` recorder and `replay-kit/ui` dashboards against an in-browser store (no backend required). To run it yourself:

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
