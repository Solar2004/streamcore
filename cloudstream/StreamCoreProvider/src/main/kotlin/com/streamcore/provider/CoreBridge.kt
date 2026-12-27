package com.streamcore.provider

import com.lagradost.cloudstream3.app
import org.json.JSONObject
import java.net.URLDecoder
import java.net.URLEncoder

/**
 * Thin HTTP bridge to the StreamCore add-on (Stremio surface + api/ext endpoints).
 * The core owns every scraper and the source base URLs; this extension only
 * translates CloudStream's MainAPI calls into bridge calls.
 */
object CoreBridge {
    /** Set at build time with STREAMCORE_BRIDGE_URL; defaults to emulator loopback. */
    val DEFAULT_BASE: String = BuildConfig.STREAMCORE_BRIDGE_URL.ifBlank { "http://10.0.2.2:7000" }

    suspend fun get(baseUrl: String, path: String, params: Map<String, String> = emptyMap()): JSONObject {
        val url = baseUrl.trimEnd('/') + path
        val response = app.get(
            url,
            params = params,
            headers = mapOf("Accept" to "application/json")
        )
        return JSONObject(response.text)
    }

    // CloudStream calls MainAPI.fixUrl() on SearchResponse.url before load(); an opaque
    // core id like "cuevanas3:movies:slug" would become "<mainUrl>/cuevanas3:movies:slug".
    // Search results therefore carry an absolute synthetic URL; load() decodes the id back.
    private const val MEDIA_PREFIX = "https://streamcore.local/media/"

    fun mediaUrl(id: String): String = MEDIA_PREFIX + URLEncoder.encode(id, "UTF-8")

    fun mediaId(url: String): String {
        val raw = url.substringAfterLast('/')
        return try {
            URLDecoder.decode(raw, "UTF-8")
        } catch (_: Throwable) {
            raw
        }
    }

    fun jsonObject(value: Any?): JSONObject? = value as? JSONObject

    fun optString(obj: JSONObject, key: String): String? {
        if (!obj.has(key) || obj.isNull(key)) return null
        val value = obj.optString(key, "")
        return value.ifBlank { null }
    }

    fun optInt(obj: JSONObject, key: String): Int? {
        if (!obj.has(key) || obj.isNull(key)) return null
        return obj.optInt(key, 0)
    }

    fun headersOf(obj: JSONObject?): Map<String, String> {
        if (obj == null) return emptyMap()
        val out = linkedMapOf<String, String>()
        val keys = obj.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (!obj.isNull(key)) out[key] = obj.optString(key, "")
        }
        return out
    }
}
