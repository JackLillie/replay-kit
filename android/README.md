# Replay Kit for Android

Use this Kotlin/JVM client to send screen changes, confirmed taps, scroll
depth and funnel milestones to your Replay Kit server. You choose every
event. The client never inspects Views, Compose semantics, text fields,
accessibility events, screenshots or device identifiers.

## Gradle setup

Pin a checkout of this repository under `vendor/replay-kit` in your Android
project. Include the Kotlin build from the app’s `settings.gradle.kts`.

```kotlin
includeBuild("vendor/replay-kit/android")
```

Add the local dependency to your app module’s `build.gradle.kts`.

```kotlin
dependencies {
    implementation("dev.replaykit:replay-kit-android")
}
```

Gradle resolves this coordinate from the included build. Android supplies
`org.json` and the HTTP stack. The library targets Java 8 bytecode and
requires only the Kotlin standard library at runtime on Android. A plain JVM
host also needs `org.json:json:20250517` on its runtime classpath.

Declare network access in your app’s `AndroidManifest.xml` under `<manifest>`.

```xml
<uses-permission android:name="android.permission.INTERNET" />
```

On your server, set `allowNativeClients: true`. If you restrict `trackedPaths`,
include each possible entry path, such as `screen:Home`. If you configured
`mobileClientKey`, pass the same value as `clientKey` below. Anyone can
extract an embedded app key. Keep admin credentials out of the app.

## Consent and sessions

Keep one client for the app process. Begin only after your consent flow
allows analytics and the viewport has been measured in density-independent
pixels (dp). Starting a session also records the first screen.

```kotlin
import dev.replaykit.ReplayClient

val replay = ReplayClient(
    apiBaseUrl = "https://api.example.com/api/replays",
    buildId = "1.0.0",
)

fun onConsentGranted(widthDp: Int, heightDp: Int) {
    replay.grantConsent()
    replay.startSession("Home", viewportW = widthDp, viewportH = heightDp)
}
```

Use fixed identifiers from your code. Never pass personal data, dynamic
route arguments, URLs, typed text or labels read from a control. Skip
sensitive surfaces entirely. The client drops suspect identifiers and
strips query strings and fragments from screens. These checks cannot
recognize every kind of private data. An invalid screen ends collection
until the next valid screen.

```kotlin
replay.trackScreen("Map", stage = "engage")
replay.trackScroll(75, sectionKey = "legend")
replay.trackMilestone("route-saved", stage = "signup")
```

Call `trackScreen` once per navigation, for example in a destination callback
or a Compose `LaunchedEffect` keyed by the destination. The batch retains
its entry path and reports the current screen in `lastPath`. Align custom
`funnelStages` with the server. The furthest stage only moves forward.

- `replay.endSession()` queues a final flush and stops collection until the
  next `startSession` or `trackScreen`. A new session gets a random ID.
  When opening a visit with `trackScreen`, pass `viewportW` and `viewportH`
  in dp to override the 390 by 844 fallback.
- `replay.revokeConsent()` immediately clears the session and retry queue,
  stops the timer and marks any in-flight request cancelled. Data already
  sent cannot be recalled. Grant consent and start a fresh session to resume.
- `replay.close()` permanently shuts down the client and discards unsent
  events. Keep it alive while a flush is pending.

## Android Views

For a full-screen map, call this helper from the map’s existing confirmed
tap callback. Use the same local coordinate system for the event and the
viewport. Convert both from pixels to dp.

```kotlin
import android.view.MotionEvent
import android.view.View

fun recordMapTap(map: View, event: MotionEvent) {
    val density = map.resources.displayMetrics.density
    replay.trackTap(
        x = event.x / density, y = event.y / density,
        screenWidth = map.width / density, screenHeight = map.height / density,
        targetKey = "map-pin",
    )
}
```

For a button activated via keyboard or accessibility, record a milestone
from its click callback. Avoid inventing coordinates or counting drags as taps.

## Jetpack Compose

This example handles taps on a full-screen custom map surface. Apply
`Modifier.mapTaps(onPick)` where you own the gesture. If you already have a
tap detector, put the `trackTap` call inside it so you keep a single gesture
handler. Leave standard buttons’ click and accessibility behavior intact.

```kotlin
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput

fun Modifier.mapTaps(onPick: (Offset) -> Unit): Modifier =
    pointerInput(replay, onPick) {
        detectTapGestures { point ->
            replay.trackTap(
                x = point.x / density, y = point.y / density,
                screenWidth = size.width / density, screenHeight = size.height / density,
                targetKey = "map-pin",
            )
            onPick(point)
        }
    }
```

Taps carry normalized coordinates and a rounded Y position. Use
`interactive = false` for a confirmed dead tap and a stable `ctaLabel` for a
call to action. Three nearby taps within a second become a rage tap.

## App lifecycle

Call `onBackground()` and `onForeground()` at process transitions. If your app
uses AndroidX `lifecycle-process`, register this observer once at startup.

```kotlin
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner

fun observeProcess() {
    ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) = replay.onForeground()
        override fun onStop(owner: LifecycleOwner) = replay.onBackground()
    })
}
```

Backgrounding pauses collection and the timer and requests a best-effort
flush. Returning to the foreground resumes both and retries queued batches.
A killed process loses pending data. The client writes nothing to disk.

## Delivery

The client sends JSON to `<apiBaseUrl>/heatmap` over HTTPS with
`x-replay-platform: android` and the optional `x-replay-client-key` header.
Requests run serially off the calling thread. The default transport disables
redirects and sets connect and read timeouts to 15 seconds each. Supply a
`ReplayTransport` to use an existing HTTP stack. Honor `request.timeoutMs`
and `request.isCancelled`, then return the HTTP status or throw on failure.

- Flushes occur every 15 seconds, at 25 events, and on the `checkout` and
  `paid` stages. Set `flushIntervalMs = 0` to disable periodic work. Call
  `flush()` to request immediate delivery asynchronously.
- Each session records up to 160 events or 20 minutes. The next interaction
  starts a new session on the current screen. Event `tMs` measures elapsed
  milliseconds since the start of that session.
- The in-memory queue holds 25 batches by default and drops the oldest on
  overflow. Network errors, HTTP 408, 425, 429 and server errors retry on
  later automatic flushes with exponential cooldown, up to five attempts.
  Explicit flushes bypass the cooldown. HTTP 204 completes a batch even
  when the server chose to ignore it.

## Local checks

With JDK 17 and Gradle 9.3.1, run these commands at the repository root.
The Android tests use fake transports and need no emulator or Android SDK.
The final command also needs the repository’s Node dependencies installed.

```sh
gradle -p android test
npm run build
node android/check-ingest.mjs
```

The last check sends the exact Kotlin fixture through the local TypeScript
schema and server handler with a stub database. It makes no network requests.
