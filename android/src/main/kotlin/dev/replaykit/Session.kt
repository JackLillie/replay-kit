package dev.replaykit

import org.json.JSONArray
import org.json.JSONObject
import java.util.ArrayDeque
import java.util.UUID
import kotlin.math.roundToInt

/** Static campaign identifiers only. Omit user-specific attribution. */
class UtmTags(
    val source: String? = null,
    val medium: String? = null,
    val campaign: String? = null,
    val content: String? = null,
    val term: String? = null,
)

private val identifierPattern = Regex("[A-Za-z0-9_.:/-]+")
private val sensitivePattern = Regex(
    "(?:[0-9][ ._-]?){9}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|" +
        "eyJ[A-Za-z0-9_-]+\\.eyJ|(?:sk|pk|rk|whsec|gh[pousr]|github_pat|xox[baprs]|AIza|AKIA|ASIA)[_-]?[A-Za-z0-9_-]{16,}",
    RegexOption.IGNORE_CASE,
)
private val localePattern = Regex("[A-Za-z]{2,8}(?:[-_][A-Za-z0-9]{1,8})*")
private val spaces = Regex(" +")

// Only stable, bounded identifiers cross the wire. Drop an entire suspect value
// before truncation so no partial email, phone number or token survives.
internal fun identifier(raw: String?, limit: Int): String? {
    if (raw == null || raw.length > 240) return null
    val value = raw.trim()
    if (!identifierPattern.matches(value) || "//" in value || sensitivePattern.containsMatchIn(value)) return null
    return value.take(limit)
}

internal fun screenPath(raw: String): String? {
    if (raw.length > 240) return null
    val name = raw.substringBefore('?').substringBefore('#').trim().removePrefix("screen:")
    if (name.isEmpty()) return null
    if (name.startsWith("Bearer ", true) || name.startsWith("Basic ", true)) return null
    val safe = identifier(name.replace(spaces, "_"), 140) ?: return null
    return if (safe.startsWith('/')) safe else "screen:$safe"
}

private const val MAX_SESSION_MS = 20 * 60 * 1000L
private const val MAX_EVENTS = 160
private const val FLUSH_AT = 25 // Always below the server limit of 80 per batch.

internal class Session(
    private val path: String,
    viewportW: Int,
    viewportH: Int,
    private val buildId: String,
    locale: String?,
    variant: String?,
    utm: UtmTags?,
    initialStage: String?,
    private val stages: List<String>,
    private val startedAt: Long,
) {
    private class Tap(val x: Float, val y: Float, val at: Long)

    val id: String = UUID.randomUUID().toString().replace("-", "")
    val width = viewportW.coerceIn(200, 10_000)
    val height = viewportH.coerceIn(200, 10_000)
    private val locale = identifier(locale, 16)?.takeIf(localePattern::matches)
    private val variant = identifier(variant, 64)
    private val source = identifier(utm?.source, 80)
    private val medium = identifier(utm?.medium, 80)
    private val campaign = identifier(utm?.campaign, 80)
    private val content = identifier(utm?.content, 80)
    private val term = identifier(utm?.term, 80)

    var lastPath = path
        private set
    private var stageIndex = stages.indexOf(initialStage).coerceAtLeast(0)
    private var maxScrollPct = 0
    private var clicks = 0
    private var rageClicks = 0
    private var deadClicks = 0
    private var ctaLabel: String? = null
    private val recent = ArrayDeque<Tap>()
    private var events = JSONArray()
    private var emitted = 0
    private var dirty = false

    val ready: Boolean get() = events.length() >= FLUSH_AT
    fun expired(now: Long) = emitted >= MAX_EVENTS || elapsed(now) >= MAX_SESSION_MS

    init {
        event("screen_view", startedAt).put("targetKey", path)
    }

    private fun elapsed(now: Long) = (now - startedAt).coerceIn(0, MAX_SESSION_MS)

    private fun event(kind: String, now: Long): JSONObject {
        val item = JSONObject().put("kind", kind).put("tMs", elapsed(now))
        events.put(item)
        emitted++
        dirty = true
        return item
    }

    fun screen(path: String, stage: String?, now: Long) {
        lastPath = path
        recent.clear()
        stageIndex = maxOf(stageIndex, stages.indexOf(stage))
        event("screen_view", now).put("targetKey", lastPath)
    }

    fun milestone(key: String, stage: String, now: Long) {
        stageIndex = maxOf(stageIndex, stages.indexOf(stage))
        event("milestone", now).put("targetKey", key)
    }

    fun scroll(percent: Int, sectionKey: String?, now: Long) {
        val pct = percent.coerceIn(0, 100)
        if (pct > maxScrollPct) {
            dirty = true
            maxScrollPct = pct
        }
        val section = identifier(sectionKey, 80) ?: return
        event("section_view", now).put("sectionKey", section).put("scrollPct", pct)
    }

    fun tap(
        x: Float, y: Float, screenWidth: Float, screenHeight: Float,
        targetKey: String?, sectionKey: String?, interactive: Boolean, cta: String?, now: Long,
    ) {
        while (recent.isNotEmpty() && (now - recent.first.at > 1_000 || recent.size >= 20)) {
            recent.removeFirst()
        }
        recent.addLast(Tap(x, y, now))
        val nearby = recent.count {
            val dx = it.x - x
            val dy = it.y - y
            dx * dx + dy * dy <= 30f * 30f
        }
        clicks++
        val kind = when {
            nearby >= 3 -> {
                rageClicks++
                recent.clear()
                "rage_tap"
            }
            !interactive -> {
                deadClicks++
                "dead_click"
            }
            else -> "tap"
        }
        if (ctaLabel == null) ctaLabel = identifier(cta, 100)
        val relX = x.toDouble() / screenWidth
        event(kind, now)
            .put("targetKey", identifier(targetKey, 200) ?: lastPath)
            .put("sectionKey", identifier(sectionKey, 80))
            .put("relX", relX)
            .put("relY", y.toDouble() / screenHeight)
            .put("pageXRatio", relX)
            .put("pageY", y.roundToInt().coerceAtMost(100_000))
    }

    /** Transfer ownership of pending events. Only the session summary is cumulative. */
    fun takeBatch(now: Long): JSONObject? {
        if (!dirty) return null
        val batch = JSONObject()
            .put("sessionId", id)
            .put("path", path)
            .put("lastPath", lastPath)
            .put("platform", "android")
            .put("locale", locale)
            .put("buildId", buildId)
            .put("variant", variant)
            .put("utmSource", source)
            .put("utmMedium", medium)
            .put("utmCampaign", campaign)
            .put("utmContent", content)
            .put("utmTerm", term)
            .put("viewportW", width)
            .put("viewportH", height)
            .put("deviceType", when {
                width < 768 -> "mobile"
                width < 1100 -> "tablet"
                else -> "desktop"
            })
            .put("durationMs", elapsed(now))
            .put("maxScrollPct", maxScrollPct)
            .put("clickCount", clicks)
            .put("rageClickCount", rageClicks)
            .put("deadClickCount", deadClicks)
            .put("ctaClicked", ctaLabel != null)
            .put("ctaLabel", ctaLabel)
            .put("furthestStage", stages[stageIndex])
            .put("events", events)
        events = JSONArray()
        dirty = false
        return batch
    }
}
