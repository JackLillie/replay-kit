package dev.replaykit

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

class ReplayTransportTest {
    private val request = ReplayRequest(
        "https://example.test/heatmap", mapOf("x-replay-platform" to "android"),
        JSONObject().put("platform", "android"), 1_500,
    )

    private inner class FakeConnection(val onOpen: () -> Unit = {}) : HttpURLConnection(URL(request.url)) {
        val bytes = ByteArrayOutputStream()
        var disconnected = false
        override fun connect() = Unit
        override fun usingProxy() = false
        override fun disconnect() { disconnected = true }
        override fun getResponseCode() = 302
        override fun getOutputStream() = bytes.also { onOpen() }
    }

    @Test fun postsJsonWithTimeoutsAndNoRedirects() {
        val connection = FakeConnection()
        assertEquals(302, UrlConnectionTransport.post(request, connection))
        assertEquals("POST", connection.requestMethod)
        assertEquals("android", connection.getRequestProperty("x-replay-platform"))
        assertEquals(1_500, connection.connectTimeout)
        assertEquals(1_500, connection.readTimeout)
        assertFalse(connection.useCaches)
        assertFalse(connection.instanceFollowRedirects)
        assertEquals(request.body, connection.bytes.toString("UTF-8"))
        assertTrue(connection.disconnected)
    }

    @Test fun revocationDuringConnectPreventsBodyWrite() {
        val connection = FakeConnection { request.isCancelled = true }
        UrlConnectionTransport.post(request, connection)
        assertEquals(0, connection.bytes.size())
        assertTrue(connection.disconnected)
    }
}
