package com.streamcore.provider

import com.lagradost.cloudstream3.DubStatus
import com.lagradost.cloudstream3.ErrorLoadingException
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageData
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.addEpisodes
import com.lagradost.cloudstream3.newAnimeLoadResponse
import com.lagradost.cloudstream3.newAnimeSearchResponse
import com.lagradost.cloudstream3.newEpisode
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.newTvSeriesLoadResponse
import com.lagradost.cloudstream3.newTvSeriesSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.getQualityFromName
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

/**
 * Shared MainAPI implementation for every StreamCore source.
 *
 * `mainUrl` is the StreamCore bridge base (default: Android emulator host).
 * On a physical device change it once with CloudStream's "clone site" action
 * (long-press provider) to e.g. http://192.168.1.20:7000 — the source sites
 * themselves are configured on the core with SC_BASE_* env vars.
 */
abstract class StreamCoreProvider : MainAPI() {
    abstract val sourceId: String

    /** Catalog tabs exposed by this provider; each data value is movie|series|anime. */
    protected fun tabs(vararg entries: Pair<String, String>): List<MainPageData> = mainPageOf(*entries)

    override var mainUrl = CoreBridge.DEFAULT_BASE
    override var lang = "es"
    override val hasMainPage = true
    override val hasQuickSearch = true
    override val hasChromecastSupport = false
    override val hasDownloadSupport = true
    override val usesWebView = false
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries, TvType.Anime, TvType.AnimeMovie)
    override val searchTimeoutMs: Long = 60_000
    override val getMainPageTimeoutMs: Long = 60_000
    override val loadTimeoutMs: Long = 60_000
    override val loadLinksTimeoutMs: Long = 180_000

    // ---------- parsing helpers ----------

    protected fun itemToSearchResponse(item: JSONObject): SearchResponse? {
        val id = CoreBridge.optString(item, "id") ?: return null
        val title = CoreBridge.optString(item, "title") ?: return null
        val kind = CoreBridge.optString(item, "kind") ?: "movie"
        val nativeType = CoreBridge.optString(item, "nativeType") ?: kind
        val poster = CoreBridge.optString(item, "poster")
        val isAnime = item.optBoolean("isAnime", false) || nativeType == "animes"
        // Must be an absolute URL: CloudStream's APIRepository applies fixUrl() before load().
        val mediaUrl = CoreBridge.mediaUrl(id)

        return when {
            kind == "movie" && isAnime -> newAnimeSearchResponse(title, mediaUrl, TvType.AnimeMovie, fix = false) {
                posterUrl = poster
            }
            kind == "movie" -> newMovieSearchResponse(title, mediaUrl, TvType.Movie, fix = false) {
                posterUrl = poster
            }
            isAnime -> newAnimeSearchResponse(title, mediaUrl, TvType.Anime, fix = false) {
                posterUrl = poster
            }
            else -> newTvSeriesSearchResponse(title, mediaUrl, TvType.TvSeries, fix = false) {
                posterUrl = poster
            }
        }
    }

    protected fun itemsOf(payload: JSONObject): List<SearchResponse> {
        if (!payload.optBoolean("ok", false)) return emptyList()
        val data = CoreBridge.jsonObject(payload.opt("data")) ?: return emptyList()
        val arr = data.optJSONArray("items") ?: return emptyList()
        val out = ArrayList<SearchResponse>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.optJSONObject(i) ?: continue
            itemToSearchResponse(item)?.let { out.add(it) }
        }
        return out
    }

    private fun episodeOf(ep: JSONObject): com.lagradost.cloudstream3.Episode? {
        val id = CoreBridge.optString(ep, "id") ?: return null
        val season = ep.optInt("season", 1)
        val number = ep.optInt("episode", 0)
        val title = CoreBridge.optString(ep, "title") ?: "Episodio $number"
        val poster = CoreBridge.optString(ep, "poster")
        val overview = CoreBridge.optString(ep, "overview")
        return newEpisode(
            url = id,
            fix = false,
            initializer = {
                this.name = title
                this.season = season
                this.episode = number
                this.posterUrl = poster
                this.description = overview
            }
        )
    }

    // ---------- MainAPI ----------

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse? {
        val kind = request.data.ifBlank { "movie" }
        val payload = runCatching {
            CoreBridge.get(
                mainUrl,
                "/api/ext/catalog",
                mapOf("source" to sourceId, "kind" to kind, "page" to page.toString())
            )
        }.getOrNull() ?: return null
        val items = itemsOf(payload)
        return newHomePageResponse(request, items, hasNext = items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        if (query.isBlank()) return emptyList()
        val payload = runCatching {
            CoreBridge.get(
                mainUrl,
                "/api/ext/search",
                mapOf("source" to sourceId, "q" to query)
            )
        }.getOrNull() ?: return emptyList()
        return itemsOf(payload)
    }

    override suspend fun quickSearch(query: String): List<SearchResponse> = search(query)

    override suspend fun load(url: String): LoadResponse? {
        val mediaId = CoreBridge.mediaId(url)
        val detailPayload = CoreBridge.get(
            mainUrl,
            "/api/ext/detail",
            mapOf("source" to sourceId, "id" to mediaId)
        )
        if (!detailPayload.optBoolean("ok", false)) {
            val message = CoreBridge.jsonObject(detailPayload.opt("error"))
                ?.let { CoreBridge.optString(it, "message") }
                ?: "StreamCore: no se pudo cargar el título"
            throw ErrorLoadingException(message)
        }
        val data = CoreBridge.jsonObject(detailPayload.opt("data")) ?: throw ErrorLoadingException("StreamCore: respuesta vacía")
        val item = CoreBridge.jsonObject(data.opt("item")) ?: throw ErrorLoadingException("StreamCore: título vacío")

        val id = CoreBridge.optString(item, "id") ?: mediaId
        val title = CoreBridge.optString(item, "title") ?: throw ErrorLoadingException("StreamCore: título sin nombre")
        val kind = CoreBridge.optString(item, "kind") ?: "movie"
        val nativeType = CoreBridge.optString(item, "nativeType") ?: kind
        val poster = CoreBridge.optString(item, "poster")
        val plot = CoreBridge.optString(item, "synopsis")
        val year = CoreBridge.optInt(item, "year")
        val isAnime = item.optBoolean("isAnime", false) || nativeType == "animes"

        if (kind == "movie") {
            val type = if (isAnime) TvType.AnimeMovie else TvType.Movie
            return newMovieLoadResponse(title, url, type, id) {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
            }
        }

        val epPayload = CoreBridge.get(
            mainUrl,
            "/api/ext/episodes",
            mapOf("source" to sourceId, "id" to id)
        )
        val episodes = ArrayList<com.lagradost.cloudstream3.Episode>()
        if (epPayload.optBoolean("ok", false)) {
            val epData = CoreBridge.jsonObject(epPayload.opt("data"))
            val arr = epData?.optJSONArray("episodes") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val ep = arr.optJSONObject(i) ?: continue
                episodeOf(ep)?.let { episodes.add(it) }
            }
        }
        episodes.sortWith(compareBy({ it.season ?: 0 }, { it.episode ?: 0 }))

        if (isAnime) {
            return newAnimeLoadResponse(title, url, TvType.Anime) {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
                addEpisodes(DubStatus.Subbed, episodes)
            }
        }
        return newTvSeriesLoadResponse(title, url, TvType.TvSeries, episodes) {
            this.posterUrl = poster
            this.plot = plot
            this.year = year
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        val streamMediaId = CoreBridge.mediaId(data)
        val payload = runCatching {
            CoreBridge.get(
                mainUrl,
                "/api/ext/streams",
                mapOf("source" to sourceId, "id" to streamMediaId, "probe" to "1")
            )
        }.getOrNull() ?: return false
        if (!payload.optBoolean("ok", false)) return false
        val dataObj = CoreBridge.jsonObject(payload.opt("data")) ?: return false
        val streams = dataObj.optJSONArray("streams") ?: return false

        var emitted = 0
        for (i in 0 until streams.length()) {
            val stream = streams.optJSONObject(i) ?: continue
            val url = CoreBridge.optString(stream, "url") ?: continue
            val label = CoreBridge.optString(stream, "label") ?: "Online"
            val quality = CoreBridge.optString(stream, "quality") ?: ""
            val referer = CoreBridge.optString(stream, "referer") ?: ""
            val container = CoreBridge.optString(stream, "container") ?: "hls"
            val headers = CoreBridge.headersOf(CoreBridge.jsonObject(stream.opt("headers")))
            val type = if (container.equals("hls", ignoreCase = true)) ExtractorLinkType.M3U8 else ExtractorLinkType.VIDEO
            val link = newExtractorLink(
                source = "StreamCore · $name",
                name = label,
                url = url,
                type = type
            ) {
                this.referer = referer
                this.headers = headers
                this.quality = getQualityFromName(quality)
            }
            callback(link)
            emitted++
        }
        return emitted > 0
    }
}

class Cuevana3Provider : StreamCoreProvider() {
    override val sourceId = "cuevanas3"
    override var name = "StreamCore · Cuevana 3"
    override val hasDownloadSupport = true
    override val mainPage = tabs(
        "movie" to "Películas",
        "series" to "Series",
        "anime" to "Anime"
    )
}

class PelisFlixProvider : StreamCoreProvider() {
    override val sourceId = "pelisflix1"
    override var name = "StreamCore · PelisFlix"
    override val hasDownloadSupport = true
    override val mainPage = tabs(
        "movie" to "Películas",
        "series" to "Series"
    )
}

class CineHaxProvider : StreamCoreProvider() {
    override val sourceId = "cinehax"
    override var name = "StreamCore · CineHax"
    override val hasDownloadSupport = true
    override val mainPage = tabs(
        "movie" to "Películas",
        "series" to "Series"
    )
}

class AnimeOnlineProvider : StreamCoreProvider() {
    override val sourceId = "animeonline"
    override var name = "StreamCore · AnimeOnline"
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Anime, TvType.AnimeMovie, TvType.TvSeries)
    override val mainPage = tabs(
        "anime" to "Anime"
    )
}

class LaMovieProvider : StreamCoreProvider() {
    override val sourceId = "lamovie"
    override var name = "StreamCore · LaMovie"
    override val hasDownloadSupport = true
    override val mainPage = tabs(
        "movie" to "Películas",
        "series" to "Series",
        "anime" to "Anime"
    )
}
