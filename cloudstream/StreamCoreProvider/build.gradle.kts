// Integer version -> CI passes BUILD_VERSION = github.run_number so every build
// is an upgrade CloudStream can pick up (local builds default to 1).
version = System.getenv("BUILD_VERSION")?.toIntOrNull() ?: 1

cloudstream {
    description = "StreamCore ES bridge: Cuevana 3, PelisFlix, CineHax, AnimeOnline and LaMovie through one core."
    authors = listOf("killywilly")
    // 0 Down, 1 Ok, 2 Slow, 3 Beta-only
    status = 1
    tvTypes = listOf("Movie", "TvSeries", "Anime")
    requiresResources = false
    language = "es"
    iconUrl = "https://raw.githubusercontent.com/recloudstream/cloudstream/master/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png"
}

android {
    namespace = "com.streamcore.provider"
    buildFeatures {
        buildConfig = true
    }
    defaultConfig {
        val bridgeUrl = System.getenv("STREAMCORE_BRIDGE_URL")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: "http://10.0.2.2:7000"
        buildConfigField("String", "STREAMCORE_BRIDGE_URL", "\"$bridgeUrl\"")
    }
}
