# Changelog

All notable changes to `replay-kit` are documented in this file.

## [0.3.0]

- Removed lookbehind from the seven PII patterns so the recorder loads in Safari before 16.4. The text scrubber keeps the same boundaries and replacements.
- Date the visit from the elapsed time on either a recording chunk or a heatmap batch, whichever arrives first. Later uploads can correct the start earlier but never move it later. Storage keys, expiry and the event format are unchanged.

- Added opt-in Swift and Kotlin clients for screen, tap, scroll and milestone events, with in-memory retries and tests against the JavaScript server.
- Added macOS and Windows platform filters, validated matching native request headers and payloads, and restricted DOM uploads to web clients.
- Added `capturePaths` for exact public pages, removed `source` and `ref` from default query parameters and checked permission again before web retries.
- Fully masked text in marked subtrees and excluded their click targets and section labels from heatmaps.
- Added `revokeConsent()` to the TypeScript native client. It cancels outstanding delivery and discards buffered and persisted data.

## [0.2.0] - 2026-12-14

### Security
- **Core (`replay-kit/core`)**: Rewrote PII redaction patterns in `redactPiiText` to run in linear time against ReDoS inputs, added URL-encoded email, JWT, secret token prefix, SSN, Luhn-validated payment card, and international phone scrubbing, and tightened Zod schemas to reject non-finite coordinates and DEL control characters.
- **Server (`replay-kit/server`)**: Added constant-time SHA-256 digest comparison (`timingSafeCompareStrings`), streaming body byte ceilings (returning HTTP 413 before buffering oversized uploads), strict gzip bomb decompression bounds, traversal-proof R2 object key builders (`buildSafeR2Prefix`, `buildSafeR2ChunkKey`), case-insensitive public bucket refusal, and RLS policy expression validation in `generatePostgresMigrationSql`.
- **Server ingest**: Scrubbed PII from UTM tags, variant labels, CTA labels, and sanitized navigation paths on ingest; failed closed with HTTP 401 when custom `authorizeAdmin` hooks throw.
- **MCP (`replay-kit/mcp`)**: Enforced strict JSON-RPC 2.0 request/ID/params validation, 256 KB request body caps, 20-message batch caps, strict Zod argument validation matching `additionalProperties: false`, bounded tool response payloads (`maxResponseBytes`, default 64 KB) with safe JSON truncation, and error isolation so database or logger exceptions never leak internal messages.

### Performance and Reliability
- **Web (`replay-kit/web`)**: Cached layout metrics to avoid forced reflows during scroll and click handlers, bounded in-memory rrweb event buffers with automatic splitting when raw chunks exceed limits, trimmed oversized `sendBeacon` heatmap payloads via binary search under the 60 KB beacon ceiling, added transient fetch retries with a per-endpoint circuit breaker (`isTransportCircuitOpen`, `resetTransportCircuitBreaker`), hardened DOM/SSR/storage error paths, and prevented zombie recorders on unmount or consent revocation.
- **React Native (`replay-kit/native`)**: Split queued flushes to respect the 80-event batch ceiling, serialized offline queue hydration across concurrent flushes, added per-request `AbortController` timeouts (`requestTimeoutMs`), capped persisted queue storage (`maxStorageBytes`), dropped permanently rejected batches (204/400/404/413/422), and bounded transient retries (`maxRetriesPerBatch`) with exponential backoff.
- **Server (`replay-kit/server`)**: Added composite and partial PostgreSQL indexes in DDL output, concurrent bounded R2 chunk reads and paginated R2 deletes, single-pass funnel and heatmap aggregation, and batched TTL purging (`purgeExpiredReplays`) that cleans R2 objects before deleting session rows.
- **UI (`replay-kit/ui`)**: Fixed dashboard fetch race conditions using request IDs and `AbortController`, resolved stale closures on keyboard and playback controls, ensured `rrweb` Replayer instances and canvas backing buffers are destroyed on unmount, memoized heatmap selector bounding-box lookups per redraw, and guarded cross-origin iframe `contentDocument` access.

### Dashboards and event timing
- **UI (`replay-kit/ui`)**: Redesigned both dashboards. Sessions are a table, the recorded page fills the pane, and every event sits on a five-lane timeline (clicks, rage clicks, dead clicks, pages and sections, funnel steps) with a log that follows playback. Light theme by default, `theme="dark"` available; `accentColor` is optional and defaults to the text colour. The heatmap preview scales to fit its pane, has a colour key, and draws rage and dead clicks above ordinary clicks. Layout holds at 390px.
- **Event times**: Each click and funnel event now carries `tMs`, its time since the visit started. The server dates events and the session start from it, so events no longer bunch at the moment their batch arrived. Older clients that send no `tMs` behave as before. No schema change.
- **Clock alignment**: The recorder writes one `rk-clock` custom event so the dashboard can line the timeline up with the recording.
- **Player**: Blocked areas (`data-replay-block`, `.rr-block`) are shaded and labelled "Hidden from the recording". The replayed pointer is an arrow with a ring on each click and a red ring during a rage click. The timeline has a "Recording" lane showing which part of the visit has video. The pointer's trail is short and quiet.
- **Heatmap**: Opens on the viewer's own screen size. Rage and dead clicks get a ring, so the label under them stays readable. The five most clicked elements are numbered on the page and in the table, with each number placed clear of the element's own text. Clicks on elements that are not in the previewed state of the page are counted but no longer drawn at stale coordinates, and nothing is counted or drawn until the preview has loaded. One click shows faint, repeated clicks build up and the heat spreads wider the more clicks an element took, so busy elements stand out; the blue is cleared from under rage and dead clicks so they stay red and amber. Numbers, rings and the fold label keep their size when the preview is scaled down, and each number looks for a free spot beside its element before it will sit on it. "Most clicked" lists the top five with a button for the rest. On narrow screens the toolbar says which page, screen size and period the folded filters are set to. A line under the page preview says it scrolls.
- **Replays on narrow screens**: Session rows keep the whole path, and the address above the player starts at the path instead of the site's address.
- **MCP (`replay-kit/mcp`)**: Answers name elements by the id you gave them (`apply-promo`, not "apply promo"), so an AI editor can search the codebase for it. Times and durations are whole seconds elapsed, the same rule the dashboards use.
- **Capture (`replay-kit/web`)**: A click on a `<label>` is counted once. Browsers fire a second click on the label's control, which used to double the count.

### Build, Tests, and Packaging
- **Build**: Switched `scripts/build.mjs` to invoke `typescript/bin/tsc` via `process.execPath` for cross-platform builds and enabled minification/tree-shaking across entry bundles.
- **Tests**: Expanded the test suite to 24 tests covering ReDoS resistance, gzip bombs, streaming 413 guards, R2 traversal checks, JSON-RPC 2.0 compliance, React Native retry/timeout semantics, web transport circuit breaking, SSR safety, and single-pass aggregation micro-benchmarks.
- **Packaging and Demo**: Prepared `replay-kit` for npm publication with full package metadata, added a standalone static browser demo in `demo/`, and rewrote the README with quickstart docs and detailed reference under `docs/`.

## [0.1.0] - 2026-12-06

- Initial release with six subpath exports: `replay-kit/core`, `replay-kit/server`, `replay-kit/mcp`, `replay-kit/web`, `replay-kit/native`, and `replay-kit/ui`.
