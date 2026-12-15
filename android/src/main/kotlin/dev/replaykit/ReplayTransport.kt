package dev.replaykit

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL

/** A single heatmap POST. Avoid logging the body or client key. */
class ReplayRequest internal constructor(
    val url: String,
    val headers: Map<String, String>,
    payload: JSONObject,
    val timeoutMs: Int,
) {
    // Encode on the transport thread, once for all attempts.
    val body: String by lazy { payload.toString() }

    @Volatile
    var isCancelled: Boolean = false
        internal set
}

/**
 * Called serially on a worker. Return the HTTP status or throw on network failure.
 * Respect [ReplayRequest.timeoutMs] and check [ReplayRequest.isCancelled] before writing.
 */
fun interface ReplayTransport {
    fun post(request: ReplayRequest): Int
}

internal fun heatmapUrl(apiBaseUrl: String): String {
    val uri = URI.create(apiBaseUrl.trim())
    require(uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrBlank() &&
        uri.userInfo == null && uri.query == null && uri.fragment == null) {
        "apiBaseUrl must be an HTTPS URL without credentials, query or fragment"
    }
    return uri.toASCIIString().trimEnd('/') + "/heatmap"
}

internal object UrlConnectionTransport : ReplayTransport {
    override fun post(request: ReplayRequest): Int {
        return post(request, URL(request.url).openConnection() as HttpURLConnection)
    }

    internal fun post(request: ReplayRequest, connection: HttpURLConnection): Int {
        try {
            connection.requestMethod = "POST"
            connection.doOutput = true
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.connectTimeout = request.timeoutMs
            connection.readTimeout = request.timeoutMs
            request.headers.forEach { (key, value) -> connection.setRequestProperty(key, value) }
            val bytes = request.body.toByteArray(Charsets.UTF_8)
            connection.setFixedLengthStreamingMode(bytes.size)
            if (request.isCancelled) return 204
            connection.outputStream.use {
                if (request.isCancelled) return 204
                it.write(bytes)
            }
            return connection.responseCode
        } finally {
            connection.disconnect()
        }
    }
}
