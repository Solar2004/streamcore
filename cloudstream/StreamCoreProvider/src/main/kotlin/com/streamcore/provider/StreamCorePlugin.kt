package com.streamcore.provider

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class StreamCorePlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(Cuevana3Provider())
        registerMainAPI(PelisFlixProvider())
        registerMainAPI(CineHaxProvider())
        registerMainAPI(AnimeOnlineProvider())
        registerMainAPI(LaMovieProvider())
    }
}
