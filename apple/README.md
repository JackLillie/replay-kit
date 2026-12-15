# Replay Kit for iOS and macOS

`ReplayKitClient` records the screen names, taps, scroll depth and funnel
milestones your code explicitly reports. It has no dependencies outside the
Apple SDKs. It does not import Apple’s ReplayKit, record video, inspect the
view hierarchy, install gesture recognizers or read text fields.

## Install

Use Swift 5.9 or later with iOS 15+ or macOS 12+. In Xcode, add
`https://github.com/JackLillie/replay-kit.git` as a package dependency, select
the `main` branch and link the **ReplayKitClient** product. Pin a reviewed
revision for production. For a Swift package, add these entries to your
package dependencies and your target dependencies respectively.

```swift
// In Package.dependencies
.package(url: "https://github.com/JackLillie/replay-kit.git", branch: "main")

// In Target.dependencies
.product(name: "ReplayKitClient", package: "replay-kit")
```

Enable `allowNativeClients: true` on the [Replay Kit server](../docs/REFERENCE.md).
Use a server version that accepts your platform, including `macos` for Mac
apps. If you set `trackedPaths`, include every possible entry screen, such as
`screen:Home` and `screen:Plans`. A session can start on any approved screen.
When the server sets `mobileClientKey`, supply the same public value as
`clientKey`. Anyone can extract an app’s client key. Keep admin and MCP keys
out of the app.

## Consent and events

Retain one client per scene on the main actor. Use an HTTPS base URL such as
`https://example.com/api/replays` without credentials, a query or a fragment.
The initializer throws
`ReplayConfigurationError` for invalid configuration.

```swift
import Foundation
import ReplayKitClient

@MainActor
func makeReplay(baseURL: URL, optedIn: Bool, size: CGSize) throws -> ReplayClient {
    let replay = try ReplayClient(apiBaseURL: baseURL, buildID: "1.0")
    replay.setConsent(optedIn)
    replay.startSession(screen: "Home", viewport: size)
    return replay
}
```

Collection starts **off**. Apply the person’s current choice on each launch.
If they opt in later, call `setConsent(true)` and report the current approved
screen. Call `revokeConsent()` or `setConsent(false)` on every client as soon
as they opt out. This stops timers, cancels delivery and discards the session
and retry queue. It cannot recall data that already reached the server.

The package privacy manifest declares unlinked product interactions for
analytics. Review your app’s disclosures against how you use the data,
including any server-side enrichment or association with accounts.

- Use a short, fixed vocabulary such as `Plans`, `choose-plan` and
  `trial_started`. Never interpolate names, URLs, account IDs, typed text,
  search terms, token values or localized control titles. This applies to
  campaign codes, variants and CTA labels too.
- Call `endSession()` before showing a sensitive screen. Report no events
  there. A subsequent `trackScreen` starts a new session. Ending a session
  still allows previously collected events to be delivered.
- The client rejects unsupported characters and common credential, email
  and long numeric patterns. These filters cannot recognize every personal
  value. A rejected screen name ends the visit. Use ASCII letters, numbers,
  spaces, hyphens, periods, underscores, slashes and colons. `Plan List`
  becomes `screen:Plan_List`. Existing `screen:` and `/` prefixes are preserved.

## SwiftUI

This example uses `SpatialTapGesture` (iOS 16+, macOS 13+) on one approved
control. The named coordinate space and viewport cover the same view. The
button action records a milestone even for keyboard activation.

```swift
import SwiftUI
import ReplayKitClient

@available(iOS 16, macOS 13, *)
@MainActor
struct PlansView: View {
    let replay: ReplayClient
    let choosePlan: () -> Void

    var body: some View {
        GeometryReader { area in
            Button("Choose plan") {
                replay.trackMilestone("plan_chosen", stage: "checkout")
                choosePlan()
            }
            .simultaneousGesture(
                SpatialTapGesture(coordinateSpace: .named("plans"))
                    .onEnded { tap in
                        replay.trackTap(at: tap.location, in: area.size,
                                        targetKey: "choose-plan",
                                        sectionKey: "plans", ctaLabel: "choose-plan")
                    }
            )
            .onAppear {
                replay.trackScreen("Plans", stage: "paywall", viewport: area.size)
            }
        }
        .coordinateSpace(name: "plans")
    }
}
```

Forward lifecycle changes once at the scene root, where `replay` is your
retained client. Keep this attached as the person navigates between screens.

```swift
@Environment(\.scenePhase) private var phase

// Apply this modifier to the root view.
.onChange(of: phase) { next in
    switch next {
    case .active: replay.handleAppStateChange(.active)
    case .inactive: replay.handleAppStateChange(.inactive)
    case .background: replay.handleAppStateChange(.background)
    @unknown default: replay.handleAppStateChange(.inactive)
    }
}
```

## UIKit

Call `replay.trackScreen("Plans", stage: "paywall", viewport: view.bounds.size)`
in `viewDidAppear`. In an existing handler for an approved control, convert
the location into that same view’s coordinates. Skip the tap for an
activation without a touch.

```swift
import UIKit
import ReplayKitClient

@MainActor
func chosePlan(replay: ReplayClient, touch: UITouch?, in view: UIView) {
    if let touch {
        let p = touch.location(in: view)
        let point = CGPoint(x: p.x - view.bounds.minX, y: p.y - view.bounds.minY)
        replay.trackTap(at: point, in: view.bounds.size, targetKey: "choose-plan")
    }
    replay.trackMilestone("plan_chosen", stage: "checkout")
}
```

In your scene delegate, forward `sceneWillResignActive`, `sceneDidEnterBackground`
and `sceneDidBecomeActive` to `handleAppStateChange` with `.inactive`,
`.background` and `.active` respectively. In AppKit, convert unflipped view
coordinates to a top-left origin before calling `trackTap`.

## Delivery and limits

- The client posts JSON to `<baseURL>/heatmap`. The `x-replay-platform`
  header and body agree (`ios` or `macos`, including Mac Catalyst as `macos`).
  The optional key travels in `x-replay-client-key`. The ephemeral session
  disables cookie, URL cache and credential storage and refuses redirects.
- Events use elapsed milliseconds (`tMs`). `path` is the entry screen and
  `lastPath` is the most recent screen. The next interaction starts a fresh
  random session after 20 minutes or 160 events. Use `startSession` for an
  explicit boundary and to supply optional `locale`, `variant`,
  `ReplayCampaign` or `initialStage` values.
- Pass points and sizes in the same coordinate space. Ratios are clamped
  to 0 through 1. Three nearby taps within 30 points and one second produce
  a `rage_tap`. Set `interactive: false` for a dead tap. Use
  `trackScroll(75, sectionKey: "features")` for a section view or omit the
  section for a depth update only.
- Batches flush at 25 events, every 15 seconds, on immediate stages and
  when the scene becomes inactive. Capture and the timer pause until the
  scene is active. Background delivery is best effort. The SDK requests
  no additional execution time. Call `await replay.flush()` to attempt
  delivery now, including during retry backoff.
- The in-memory queue holds up to 25 batches and 512 KiB of JSON, dropping
  the oldest first. Process exit discards unsent data. Timeouts, network
  failures, HTTP 408, 425, 429 and 5xx get up to five total attempts per
  batch. Automatic flushes respect exponential backoff from 1 to 60 seconds.
  A lost response can cause a duplicate. HTTP 204 ends retries and can
  indicate disabled ingestion, a key mismatch or an unlisted path.
- Pass `options: ReplayOptions` to customize the stage order and immediate
  stages (default `checkout` and `paid`). Match the server’s stage order.
  Only configured stages advance the funnel.

### ReplayOptions limits

| Property | Default | Accepted values |
| --- | --- | --- |
| `flushInterval` | 15 s | 1 to 86,400 s, or 0 to disable periodic flushes and retries |
| `requestTimeout` | 15 s | 0.05 to 60 s |
| `maxQueuedBatches` | 25 | 1 to 200 |
| `maxQueueBytes` | 524,288 | 16,384 to 4,194,304 bytes |
| `maxAttempts` | 5 | 1 to 20, including the first attempt |

## Test locally

Run `swift test` from the repository root on macOS. Tests use synthetic
requests and an injected transport.

To check the actual Swift requests against the repository’s JavaScript
schema, native client guards and ingest handler, install the root npm
dependencies and run the following from the repository root. This optional
check runs in process with a stub database.

```sh
npm run build
(
    set -eu
    fixtures="$(mktemp -d)"
    trap 'rm -f "$fixtures/ios.json" "$fixtures/macos.json"; rmdir "$fixtures"' EXIT
    REPLAY_KIT_FIXTURES="$fixtures" swift test --filter testNativeRequestAndTimeline
    node apple/check-ingest.mjs "$fixtures"
)
```
