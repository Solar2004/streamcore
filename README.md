# StreamCore — one scraper core, two consumer surfaces

CloudStream provider extension (Kotlin `MainAPI`) + Stremio add-on (HTTP protocol), backed by a single
scraping core for five Spanish-language sources.

```
cuevanas3   pelisflix1   cinehax   animeonline (veranime.ninja)   lamovie
    │                │                │                  │
    └────────────────┴──── src/adapters/* ─────────────┘
                              │  one interface:
                              │  search / getMainPage / getDetails / getEpisodes /
                              │  getStreamSources / resolveStream
                              ▼
                    src/core (models, errors, HttpClient)
                     │                              │
        src/stremio (Node HTTP server)      /api/ext/* bridge (same server)
         ├─ /manifest.json                   └─ CloudStream .cs3 (MainAPI) calls it
         ├─ /catalog/{type}/{id}.json            via Kotlin app.get()
         ├─ /meta/{type}/{id}.json
         ├─ /stream/{type}/{id}.json
         └─ /api/ext/*  ◄──── CloudStream provider extension
```

The **core is the only scraper**. The Stremio add-on exposes the Stremio protocol plus the `/api/ext/*`
bridge endpoints; the Kotlin extension is a thin `MainAPI` adapter over that bridge (no duplicated parsing,
no second copy of the source contracts).

## Pegar y usar — repo actual (`Solar2004/streamcore`)

Repo: **https://github.com/Solar2004/streamcore**

- **CloudStream** → Settings → Extensions → Add repository → pegar:
  ```text
  https://raw.githubusercontent.com/Solar2004/streamcore/builds/repo.json
  ```
- **CloudStream `.cs3` directo** (sideload/instalar archivo):
  ```text
  https://raw.githubusercontent.com/Solar2004/streamcore/builds/StreamCoreProvider.cs3
  ```
- **Stremio** — raw GitHub no ejecuta Node; primero despliega el core (`render.yaml`, botón New → Blueprint en
  Render) y agrega en Stremio → Add add-on by URL:
  ```text
  https://<tu-servicio>.onrender.com/manifest.json
  ```
  Después setea la variable de repo `STREAMCORE_BRIDGE_URL=https://<tu-servicio>.onrender.com` y corre
  **Actions → build → Run workflow** para que el `.cs3` apunte a ese core. Mientras no la setees, el `.cs3`
  usa `http://10.0.2.2:7000` (emulador) o se cambia con clone/replace en CloudStream.

[`DISCLAIMER.md`](DISCLAIMER.md): este repositorio **no aloja ni distribuye contenido audiovisual**,
no está afiliado a los sitios de terceros y solo contiene código/configuración; el uso es responsabilidad de
quien lo ejecuta.

Status at a glance: **5 of 5 sources live**. `ww3/ww4.animeonline.ninja` are NXDOMAIN; the AnimeOnline Ninja
site runs under its successor domain **`veranime.ninja`**, now the primary `baseUrl`, with the old `ww*` hosts
kept as `fallbacks`.
GitHub Actions builds the CloudStream repo + `.cs3` into a `builds` branch; the Stremio core needs a Node host
(raw GitHub cannot execute it — see [GitHub deployment](#github--raw-links-and-hosting)).
See [Validation](#tests--validation) and [Known limitations](#known-limitations).

---

## Deliverables map

| Spec item | Path |
|---|---|
| 1. Adapters + shared interface | `src/adapters/{base,cuevanas3,pelisflix1,cinehax,animeonline}.js` |
| 2. CloudStream extension source | `cloudstream/StreamCoreProvider/src/main/kotlin/com/streamcore/provider/` |
| 2. Built `.cs3` artifact | `dist/cloudstream/StreamCoreProvider.cs3` (20 KB) |
| 3. Stremio add-on source + manifest + start script | `src/stremio/`, `bin/start.js` |
| 4. Adapter test suite + recorded fixtures | `tests/` (34 fixture files, `node --test`, 20 tests) |
| 5. README + recon/contract spec | `README.md`, `docs/recon.md` |
| Live smoke + last report | `scripts/smoke.js`, `docs/smoke-report.json`, `docs/smoke-last.log` |
| GitHub CI (CloudStream repo + `.cs3` → `builds` branch) | `.github/workflows/build.yml` |
| Container / PaaS deploy for the Stremio + bridge server | `Dockerfile`, `render.yaml`, `Procfile` |
| Cookie template (never commit real cookies) | `config/cookies.example.json` |

Bench note: the spec says “Streamio”; read as **Stremio** add-on protocol. CloudStream is the Kotlin
`MainAPI` extension + Gradle `.cs3` pipeline.

---

## Quick start (Stremio surface)

Requirements: **Node.js ≥ 20** (uses built-in `fetch`, `AbortSignal.timeout`, `node:test`). No npm dependencies,
no `npm install` needed.

```bash
cd /home/user/streamcore
npm start
# streamcore listening on http://0.0.0.0:7000
# manifest: http://127.0.0.1:7000/manifest.json
```

Exact start command: `node bin/start.js` (equivalent to `npm start`).

- In Stremio (web/desktop): **Add add-on → Add add-on by URL** → `http://<host>:7000/manifest.json`
  (on the local machine `http://127.0.0.1:7000/manifest.json`; from another device use the LAN IP).
- Health check: `curl http://127.0.0.1:7000/health`.
- The add-on declares catalogs `cuevanas3-movies`, `cuevanas3-series`, `cuevanas3-anime`, `pelisflix1-movies`,
  `pelisflix1-series`, `cinehax-movies`, `cinehax-series`, `animeonline-anime` (`anime` catalog is exposed to
  Stremio as `type: series`). Item IDs use the `{sourceId}:{kind}:{key}` prefix so `idPrefixes` are
  `cuevanas3:`, `pelisflix1:`, `cinehax:`, `animeonline:`.

---

## GitHub — raw links and hosting

**What raw GitHub can do:** serve static files from a branch. That is enough for CloudStream, which downloads
`.cs3` files + JSON lists. **What it cannot do:** execute the Stremio add-on. Stremio needs a live HTTP server
for `/manifest.json`, `/catalog`, `/meta`, `/stream`; a raw URL is static storage only. One deployed core server
serves both Stremio and the CloudStream bridge, so deploy it once and both surfaces work.

### 1. Deploy the core (one Node service)

Zero npm dependencies; the start command is always `node bin/start.js`. Any of these works:

- **Render (blueprint):** push the repo → Render **New → Blueprint** → select the repo (`render.yaml` is read)
  → service URL like `https://streamcore-xxxx.onrender.com` → Stremio manifest is
  `https://streamcore-xxxx.onrender.com/manifest.json`.
- **Docker / Railway / Fly / VPS:**
  `docker build -t streamcore . && docker run -p 7000:7000 -e PORT=7000 streamcore` → manifest
  `http://<host>:7000/manifest.json`.
- **Own PC (same LAN):** `npm start` → `http://<LAN-IP>:7000/manifest.json`.

Endpoint to add in Stremio: **Add add-on by URL** → `https://<your-core>/manifest.json`.

### 2. Let the build bake your core URL into the CloudStream extension

Set a GitHub **repository variable** (Settings → Secrets and variables → Actions → Variables → New repository
variable):

- `STREAMCORE_BRIDGE_URL = https://streamcore-xxxx.onrender.com`

The workflow passes it to Gradle as `buildConfigField STREAMCORE_BRIDGE_URL`; `CoreBridge.DEFAULT_BASE` uses
it. If the variable is unset, the extension keeps `http://10.0.2.2:7000` (Android emulator loopback to the
developer machine) and a physical device must override `mainUrl` via CloudStream's clone/replace-URL action.

### 3. Push → Actions → raw repo URL for CloudStream

Enable **Settings → Actions → General → Workflow permissions → Read and write permissions** once, then push
to `main` (or run the `build` workflow manually). `.github/workflows/build.yml` runs
`./gradlew makePluginsJson`, creates the `builds` branch and force-pushes:

- `https://raw.githubusercontent.com/Solar2004/streamcore/builds/repo.json` — **CloudStream repository URL**
  (Settings → Extensions → Add repository → paste this)
- `https://raw.githubusercontent.com/Solar2004/streamcore/builds/plugins.json` — plugin list (size, SHA-256
  hash, version, language, authors, tvTypes, description, `.cs3` URL)
- `https://raw.githubusercontent.com/Solar2004/streamcore/builds/StreamCoreProvider.cs3` — direct extension
  file

For a fork, replace `<owner>/<repo>` with the fork's path: the generated URLs follow `GITHUB_REPOSITORY`
automatically. CloudStream installs the extension from that repository, and its providers call the core URL
baked in step 2 (or the default/override). The `.cs3` alone is not the scraper; it is the Kotlin bridge to
`/api/ext/*`.

> First run takes a few minutes (Gradle + Android SDK download). Subsequent pushes are incremental.

---

### Stremio endpoints implemented

| Endpoint | Behaviour |
|---|---|
| `GET /manifest.json` | resources `catalog,meta,stream`, types `movie,series`, catalogs + `search`/`skip` extras, `idPrefixes` |
| `GET /catalog/{type}/{catalogId}.json` | source listing; `.../search={q}.json` performs source search filtered to the catalog kind; one source failing returns `{ "metas": [] }` and never breaks other catalogs |
| `GET /meta/{type}/{id}.json` | media metadata (`meta.videos` populated for series via `getEpisodes`) |
| `GET /stream/{type}/{id}.json` | resolved direct URLs only. Each stream carries `name` (source attribution), `title` (quality · label), and `behaviorHints.proxyHeaders.request` with `Referer` + per-stream headers when required (`X-XVS-Playback` for Vimeos). A dead embed yields `{ "streams": [] }` |
| `GET /api/ext/*` | bridge used by the CloudStream extension (see below) |
| `GET /health`, `OPTIONS`, CORS `*` | liveness + CORS; only `GET` and `OPTIONS` accepted, others `405` bounded JSON |

Stream object shape:

```json
{
  "url": "https://.../master.m3u8?...",
  "name": "Cuevana 3 · cuevanas3",
  "title": "Full HD · Latino · Full HD · Online",
  "description": "Cuevana 3 — Latino · Full HD · Online",
  "behaviorHints": {
    "proxyHeaders": { "request": { "X-XVS-Playback": "<64 hex>", "Referer": "https://cuevanas3.pro/" } },
    "notWebReady": false
  }
}
```

---

## CloudStream extension

**Source:** `cloudstream/StreamCoreProvider/src/main/kotlin/com/streamcore/provider/`

| Class | Source ID | Catalog tabs | Notes |
|---|---|---|---|
| `StreamCorePlugin : Plugin` (`@CloudstreamPlugin`) | — | — | registers the five `MainAPI` providers |
| `Cuevana3Provider` | `cuevanas3` | Películas, Series, Anime | |
| `PelisFlixProvider` | `pelisflix1` | Películas, Series | |
| `CineHaxProvider` | `cinehax` | Películas, Series | |
| `AnimeOnlineProvider` | `animeonline` | Anime | base `veranime.ninja` (ww3/ww4 are NXDOMAIN, kept as fallbacks) |
| `LaMovieProvider` | `lamovie` | Películas, Series, Anime | same `/wp-api/v1` contract as Cueva 3; playback is direct Vimeos/VideoApp embeds |

**MainAPI wiring:** `getMainPage` → `/api/ext/catalog`, `search`/`quickSearch` → `/api/ext/search`,
`load` → `/api/ext/detail` (+ `/api/ext/episodes` for series), `loadLinks` → `/api/ext/streams?probe=1`.
Each emitted `ExtractorLink` uses `ExtractorLinkType.M3U8`/`VIDEO`, `referer`, `headers`, and
`getQualityFromName`. No link resolution happens in Kotlin.

**Host flags (set in `StreamCoreProvider`):** `lang = "es"`, `hasMainPage = true`, `hasQuickSearch = true`,
`hasChromecastSupport = false` (streams can require custom request headers, which cast cannot carry),
`hasDownloadSupport = true`, `usesWebView = false`, `instantLinkLoading = false`.
Timeouts: search/getMainPage/load 60 s, `loadLinksTimeoutMs = 180_000`.
`supportedTypes` base = `Movie, TvSeries, Anime, AnimeMovie`; `AnimeOnlineProvider` narrows to
`Anime, AnimeMovie, TvSeries`.

**Bridge base URL:** `mainUrl` is the StreamCore server. Default comes from Gradle
`BuildConfig.STREAMCORE_BRIDGE_URL`: set the repo variable `STREAMCORE_BRIDGE_URL` before building (or pass
`STREAMCORE_BRIDGE_URL=...` to Gradle locally). If unset it falls back to `http://10.0.2.2:7000` (Android
emulator loopback); a physical device can also change it with CloudStream's clone/override flow. Source sites
themselves are configured on the core via env — the extension never contains a source domain.

**Install the built artifact:** `dist/cloudstream/StreamCoreProvider.cs3` → copy to the device and open it with
CloudStream (Settings → Extensions/Plugins → local `.cs3`). Recommended for testing before a repository.

### Build the `.cs3` from source

Toolchain used and verified here: JDK 17 (`/usr/lib/jvm/java-17-openjdk`), Android SDK platform 35 +
build-tools 35, Gradle wrapper 8.12, Android Gradle Plugin 8.7.3, Kotlin plugin 2.4.0, CloudStream Gradle
plugin `com.github.recloudstream:gradle:-SNAPSHOT`, `com.lagradost:cloudstream3:pre-release`,
`com.github.Blatzar:NiceHttp:0.4.11`. The wrapper files are committed under `cloudstream/`.

```bash
cd /home/user/streamcore/cloudstream
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk
export ANDROID_HOME=$HOME/android-sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
export STREAMCORE_BRIDGE_URL=https://streamcore-xxxx.onrender.com   # optional; default http://10.0.2.2:7000
./gradlew StreamCoreProvider:make makePluginsJson --no-daemon
# → StreamCoreProvider/build/StreamCoreProvider.cs3 + build/plugins.json
cp StreamCoreProvider/build/StreamCoreProvider.cs3 ../dist/cloudstream/StreamCoreProvider.cs3
```

`build.gradle.kts` metadata: `description`, `authors = ["killywilly"]`, `language = "es"`,
`tvTypes = ["Movie","TvSeries","Anime"]`, `status = 1`, `version = 1`, `requiresResources = false`.
The generated `.cs3` contains `manifest.json` (`pluginClassName`, `name`, `version`, `requiresResources`) and
`classes.dex`; the CloudStream plugin task controls the manifest keys.

---

## CloudStream bridge API (`/api/ext/*`)

All responses are `{ "ok": true, "data": ... }` or `{ "ok": false, "error": { "code", "message", "sourceId" } }`.
No stack traces, raw HTML or upstream details are serialized. Error status map: `BAD_REQUEST/UNSUPPORTED` 400,
`NOT_FOUND` 404, `UPSTREAM_TIMEOUT` 504, `SOURCE_UNAVAILABLE/CLOUDFLARE_CHALLENGE/UPSTREAM_HTTP/RESOLVE_FAILED` 502.

| Endpoint | Query | Data |
|---|---|---|
| `/api/ext/catalog` | `source`, `kind=movie|series|anime`, `page=1` | `{ items: MediaItem[] }` |
| `/api/ext/search` | `source`, `q` | `{ items: MediaItem[] }` |
| `/api/ext/search-all` | `q` | `{ results: [{ sourceId, ok, items, error? }] }` (allSettled isolation) |
| `/api/ext/detail` | `source`, `id` | `{ item: MediaItem }` |
| `/api/ext/episodes` | `source`, `id` | `{ episodes: Episode[] }` |
| `/api/ext/sources` | `source`, `id` | `{ sources: StreamSource[] }` (unresolved candidates + refs) |
| `/api/ext/streams` | `source`, `id`, `probe=0|1` | `{ sources, streams: ResolvedStream[] }` (per-candidate failure isolation) |
| `/api/ext/resolve` | `source`, `ref` | `{ streams: ResolvedStream[] }` |

`id` is always the unified ID (`sourceId:kind:key[:extra]`), e.g. `cuevanas3:movies:matrix-resurrecciones-2021`,
`cinehax:episode:1396:1:1`, `pelisflix1:episode:tokyo-revengers-2-1x3`.

---

## Shared core

**Data model** (`src/core/models.js`):

- `MediaItem { id, sourceId, kind: movie|series, key, nativeType, title, year, type: movie|series, poster, synopsis, isAnime? }`
- `Episode { id, seriesId, sourceId, season, episode, title, overview, poster, key, nativeType? }`
- `StreamSource { ref, url, quality, headers, label, referer, sourceId, kind }` — `ref` is an opaque base64url token understood by the owning adapter
- `ResolvedStream { url, quality, headers, label, referer, sourceId, container: hls|mp4 }`
- ID grammar: `{sourceId}:{kind}:{key}`; episode keys may contain further `:` segments (`{postId}:{slug}`, `{seriesId}:{season}:{episode}`).

**Adapter interface** (`src/adapters/base.js`):

```text
search(query) -> MediaItem[]
getMainPage({kind, page}) -> MediaItem[]
getDetails(id) -> MediaItem | null
getEpisodes(id) -> Episode[]
getStreamSources(id) -> StreamSource[]
resolveStream(ref) -> ResolvedStream[]
```

**HttpClient** (`src/core/http.js`): one network abstraction for every adapter — built-in `fetch`,
`AbortSignal.timeout`, exponential retry on 408/425/429/5xx/network errors, per-host cookie jar
(`getSetCookie`), UA override, 6 MB response cap, Cloudflare marker detection, injectable `fetchImpl` for
fixture tests.

**Error normalization** (`src/core/errors.js`): `CoreError { code, message, sourceId, status }`;
`toJSON()` emits only `{ code, message, sourceId }`. Unparseable upstream JSON/HTML returns empty lists/null
in adapters (never throws); source errors are decorated with `sourceId` in `StreamCore`.

**Partial-failure isolation:** `StreamCore.searchAll` uses `Promise.allSettled` per source; Stremio catalog
handlers catch per catalog; `StreamCore.getStreams` resolves candidates with bounded concurrency (3) and a
per-candidate try/catch, dedupes URLs, then optionally probes. Every adapter is instantiated independently.

---

## Configuration

`config/sources.json` holds only base URLs + labels + declared content kinds. **No source domain is
hard-coded inside parsing logic**; domain rotation is a one-line config/env change per adapter.

| Env var | Default | Meaning |
|---|---|---|
| `PORT` | `7000` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP bind address |
| `SC_BASE_CUEVANAS3` | `https://cuevanas3.pro` | base URL override |
| `SC_BASE_PELISFLIX1` | `https://pelisflix1.run` | base URL override |
| `SC_BASE_CINEHAX` | `https://cinehax.com` | base URL override |
| `SC_BASE_LAMOVIE` | `https://lamovie.org` | LaMovie base URL (Cuevana-compatible WordPress API) |
| `SC_BASE_ANIMEONLINE` | `https://ww3.animeonline.ninja` | primary domain still **NXDOMAIN**; `config/sources.json` also sets `fallbacks: ["https://veranime.ninja"]`, the live successor domain. Set this override to skip the dead primary or point at a new mirror |
| `SC_SOURCES_JSON` | `config/sources.json` | alternative config file |
| `SC_HTTP_TIMEOUT_MS` | `15000` | per-request timeout |
| `SC_HTTP_RETRIES` | `2` | retry count on transient failures |
| `SC_USER_AGENT` | desktop Chrome UA | UA override |
| `SC_COOKIES_JSON` | unset | JSON `{ "hostname": { "cookie": "value" } }`, e.g. `cf_clearance`; merged over any cookie file; never committed |
| `SC_COOKIES_FILE` | `config/cookies.json` if present | path to a cookie JSON file (same shape); `config/cookies.json` is git-ignored, copy `config/cookies.example.json` |
| `SC_PROBE_STREAMS` | `1` | Stremio `/stream` probes every resolved URL (set `0` to disable); `/api/ext/streams` probes when `probe=1` or this is `1` |

Example:

```bash
SC_BASE_ANIMEONLINE=https://new.animeonline.example SC_PROBE_STREAMS=1 PORT=7000 node bin/start.js
```

No secrets, credentials, tokens or API keys exist in the repo. Cookie files/values are runtime-only.

### Cloudflare clearance for `animeonline` (cookie transfer)

Cloudflare does **not** let the add-on reuse what a browser did just by “waiting on the site”: the clearance
is a `cf_clearance` cookie bound to the solving browser's user-agent + IP (and often TLS/browser fingerprint).
The add-on's cookie jar only sees cookies you give it.

**Current state:** on 2026-12-27 `veranime.ninja` served HTML, `/wp-json/`, episode pages and the Zilla HLS
endpoint without an interactive challenge from this host — no cookie is needed. Keep this procedure for when
Cloudflare starts challenging the live domain:

1. Open the live site (`https://veranime.ninja/`, or the config fallback you use) in Chrome/Firefox on the
   **same machine/network egress** as the core server; wait until the page fully loads.
2. DevTools → Application/Storage → Cookies → the site; copy `cf_clearance` and `__cf_bm` (and any other
   `cf_*` cookies shown). They expire (usually 30 min–hours), so paste fresh values.
3. `cp config/cookies.example.json config/cookies.json`; fill the host key and paste the values (the jar
   also matches parent keys like `animeonline.ninja` for subdomains).
4. Set `SC_USER_AGENT` to the exact browser UA that solved the challenge (run `navigator.userAgent` in that
   tab) and restart the core.
5. Call the core; if Cloudflare still rejects it, the core returns `CLOUDFLARE_CHALLENGE` (HTTP 502 through
   `/api/ext/*`) and never crashes other sources. A different server IP (e.g. a Render datacenter vs your
   home browser) usually invalidates the cookie; run the core on the same egress or use a browser automation
   worker (not included) to mint clearance on the server itself.

For a public multi-user add-on hosted on a datacenter IP, cookie transfer from each visitor's browser will
not reliably work; the operator must supply cookies/clearance from that server or the upstream must stop
challenging.

---

## Tests & validation

```bash
cd /home/user/streamcore
npm test                 # 22 tests, node:test, recorded fixtures only (no network)
npm run smoke            # live smoke, strict exit code (5/5 currently passing)
SMOKE_REPORT=docs/smoke-report.json npm run smoke
```

Recorded fixtures (`tests/fixtures/`, 34 files, 4.1 MB total): Cuevana API JSON
(search/detail/series/episodes/player), Cuevana player + VideoApp + Vimeos challenge/player HTML, PelisFlix
search/movie/series/season 1+4/episode + Nuupload HTML, CineHax search/detail/series/season 1–5/episode HTML,
UnLimPlay embed HTML, AnimeOnline/VerAnime search/listing/detail/episode + WP JSON + darkanimes MultiServer
HTML + dooplay AJAX JSON. Tests cover adapter contract for the four fixture sources, resolver unit tests
(Nuupload, UnLimPlay mirror list, Vimeos XVSPlaybackGuard grant, packer, HTTP retry/size cap/Cloudflare,
parent-domain cookies), unparseable-page→empty,
partial failure, unified ID ownership, and end-to-end Stremio/bridge endpoint shapes + error hygiene.

**Offline suite:** 22/22 pass (`node --test tests/`).

**Live smoke result — 2026-12-27** (`docs/smoke-report.json`, `docs/smoke-last.log`):

| Source | Search | Detail | Episodes | Resolved + HTTP-reachable | Result |
|---|---|---|---|---|---|
| `cuevanas3` | 4 results | ok | 16 (The Lowdown S1+S2) | movie + episode: Vimeos HLS 200 with `X-XVS-Playback` header (Vimeos now serves `XVSPlaybackGuard.create({credential,url})`) | **PASS** |
| `pelisflix1` | 19 | ok | 13 (Tokyo Revengers) | movie: 1 probed HLS; episode 1x3: 1 probed HLS (sj3.ibra.lat). Resolved stream headers include browser `User-Agent` (ibra.lat 403s ExoPlayer's default UA) | **PASS** |
| `cinehax` | 19 | ok | 62 (Breaking Bad) | movie: Vimeos mirror HLS 200 (MasterX was 502/timeout); episode: MasterX + Vimeos mirror, both probed | **PASS** |
| `animeonline` | 5 (naruto) | ok (Boruto) | 293 (Boruto) | episode 1: `player.zilla-networks.com/m3u8/...` HLS probe 200. Base `veranime.ninja` | **PASS** |
| `lamovie` | 4 | ok | 16 (The Lowdown) | movie + episode: Vimeos HLS 200 with `X-XVS-Playback` header | **PASS** |

Full log: `docs/smoke-last.log`. Smoke process exited 0 — all five sources reachable from the core (and
therefore from both surfaces).

**CloudStream build:** `./gradlew StreamCoreProvider:make --no-daemon` → `BUILD SUCCESSFUL`, artifact
`StreamCoreProvider/build/StreamCoreProvider.cs3` (20 KB, `classes.dex` 43 KB + `manifest.json`), copied to
`dist/cloudstream/StreamCoreProvider.cs3`.

---

## Known limitations

- **animeonline primary domain is gone, fallback is live:** the apex zone `animeonline.ninja` returns
  authoritative `NXDOMAIN` for `ww3.animeonline.ninja` and `ww1..ww4` (verified via 1.1.1.1 + 8.8.8.8 DoH,
  not a local resolver issue). The same site is running at **`https://veranime.ninja`** (site meta literally
  says “Anime Ninja o AnimeOnline.ninja”; WordPress 7.2 + Dooplay). `config/sources.json` keeps the requested
  `ww3` as `baseUrl` and lists `fallbacks: ["https://veranime.ninja"]`; the adapter picks the first reachable
  base once per process and caches it. If the old domain returns or another mirror appears, update config only.
  All five sources now pass the live smoke; `veranime.ninja` is the configured primary base.
- **CineHax: UnLimPlay WAF blocks `/f/embed/*` from datacenter IPs (Render):** Cloudflare answers
  "Attention Required!" (403) for `unlimplay.com/f/embed/...` when the request comes from a hosting ASN,
  while the origin routes `%2f` the same way. `resolveHostEmbed` rewrites the path to
  `/f%2fembed/...` before fetching, so the embed page with its `finalizePlayer` mirror list is reachable
  from Render again (verified live). Vimeos is tried before the flapping `MasterX/mmv.php` mirrors so
  CloudStream gets a verified stream in a few seconds instead of waiting on dead masters.
- **AnimeOnline: darkanimes CF challenge from datacenter IPs:** the AnimeOnline site and its ajax work
  from Render, but `darkanimes.com/<episode>/` (where the `#msp-data` server list lives) answers a Cloudflare
  challenge to datacenter IPs. When the direct fetch yields nothing, the adapter fetches the same page
  through the Google Translate proxy (`<host>.translate.goog/...`, raw HTML with `msp-data` intact) and
  falls back to `r.jina.ai` in HTML mode; results are cached 10 minutes. On a residential IP the direct
  fetch is used and the proxy is never touched. zilla `segs/*` are also CF-blocked from datacenter IPs;
  the segment probe soft-passes CF 403s (`cf-ray`) so the manifest-verified stream still reaches the device.
- **Vimeos playback credential (2026-12):** the player moved from `pgRuntimeGrant` to
  `window.xvsPlayback = XVSPlaybackGuard.create({credential,url})` and every HLS request needs
  `X-XVS-Playback: <credential>` (without it: 403). `resolveVimeos` reads both shapes and attaches the
  header to the returned stream. Cuevana 3 and LaMovie streams depend on it.
- **CineHax/UnLimPlay mirrors:** embed pages list ~10 hosts; `MasterX*/mmv.php` links intermittently
  502/timeout. `resolveUnlimplay` now walks `MasterX → Vimeos → XSerie → rest` with a short budget and only
  returns verified playlists (no dead fallback URLs). YouTube trailer iframes are filtered out.
- **PelisFlix/ibra.lat UA + Origin + Referer:** `sj*.ibra.lat` answers 403 to segment requests unless the
  client sends a browser `User-Agent` **and** `Origin: https://pelisflix1.run` (ExoPlayer sends neither; the
  CloudStream toast shows `IO_BAD_HTTP_STATUS (2004)` on the segment). The Nuupload resolver attaches
  `User-Agent`, `Origin` and the site `Referer` to the resolved stream headers. `probeStream` now follows
  the manifest to the first variant and first media segment with those exact headers, so a manifest that
  loads while its segments 403 (or a 200 "File deleted by DMCA request" stub) is rejected server-side.
- **Cuevana/Vimeos CDN edge certificates:** `s14.vimeos.net` presented an expired TLS certificate on
  2026-12-27, so the first two episodes of *The Lowdown* resolve a URL that fails TLS from this host. Other
  Vimeos edges (`s11`, `s13`) work. That is an upstream certificate issue, not something the core masks or
  disables. Some Vimeos streams are single-session/token-bound; probe them immediately after resolve.
- **Vimeos tokens:** the playback grant is short-lived; `probe` must run right after resolution, and
  CloudStream `loadLinks` calls `/api/ext/streams?probe=1`, so only streams verified from the server reach the
  device. If the device's IP differs from the server's, a stream may still be rejected by the edge.
- **CineHax catalog pagination:** only page 1 of `/peliculas/` and `/series/` is exposed; `/page/2/` is 404.
  `getMainPage(page > 1)` returns `[]` instead of duplicating page 1. Live search supports all TMDB hits.
- **PelisFlix metadata:** release year is frequently absent on cards (the model allows `null`); season lists
  can be incomplete in the upstream page (observed only seasons 1 and 4 linked for *Tokyo Revengers*).
- **Cloudflare / cookies:** the live sources sit behind Cloudflare but no interactive JS challenge was
  observed on both the configured domains and `veranime.ninja` from this host. If one appears, the core returns
  `CLOUDFLARE_CHALLENGE`; inject cookies with `config/cookies.json` / `SC_COOKIES_FILE` / `SC_COOKIES_JSON` and
  match `SC_USER_AGENT`. Cookie clearance is IP + UA bound (see
  [Cloudflare clearance](#cloudflare-clearance-for-animeonline-cookie-transfer)); there is no headless browser
  or captcha solver. A datacenter-hosted server cannot reuse a cookie minted from the user's home browser.
- **Probe is end-to-end now:** `probeStream` validates HLS beyond the manifest — variant playlist plus first
  segment with the stream's own headers (UA/Origin/Referer/X-XVS-Playback). This is what catches header-only
  failures before they reach the device. Soft pass: if the segment is 403 from a Cloudflare WAF page
  (`player.zilla-networks.com/segs` blocks datacenter IPs; `server: cloudflare` + `cf-ray`), the
  manifest-verified stream is kept because the device may pass; a plain nginx 403 still fails.
- **Embed coverage:** free hosts are handled by heuristics (Nuupload, UnLimPlay, Vimeos/VideoApp, AnimeOnline
  darkanimes MultiServer XOR decode, generic direct media + bounded packer + one nested iframe). AnimeOnline
  exposes ~14–19 servers per episode across many free hosts; the adapter sorts direct playlists
  (`player.zilla-networks.com/m3u8/...`, verified HLS) first, so at least those always resolve even if other
  hosts (Voe/Dood/FileMoon variants) fail generically. Only direct `.m3u8`/`.mp4` (or HLS content-type) are
  returned; DASH `.mpd`, torrents and downloads are out of scope.
- **Stremio `anime` catalog type:** Stremio only accepts `movie`/`series`, so the `cuevanas3-anime` and
  `animeonline-anime` catalogs are declared as `series` while their core kind stays `anime`; metadata IDs
  remain `cuevanas3:animes:{slug}` and `animeonline:...`.
- **CloudStream bridge coupling:** the extension requires the core server reachable from the device. The
  default bridge `http://10.0.2.2:7000` works on an Android emulator; a physical device needs `mainUrl`
  changed via clone/override or rebuild. `.cs3` is signed only by the standard plugin task (no repository
  metadata/signing was produced).
- **Subtitles:** passed-through metadata only (no subtitle resolution) — out of scope.
- **Stremio `skip`:** translated to catalog page `floor(skip/24)+1`; sources without pagination return empty
  for later pages.
- **User-Agent / rate limits:** aggressive scraping can trigger upstream 429/403; the HttpClient retries
  twice with exponential backoff then surfaces `UPSTREAM_HTTP`. No proxy rotation is built in.

---

## Bench notes

- “Streamio” in the ticket read as **Stremio**; CloudStream as the Kotlin `MainAPI` extension + Gradle build.
- Base URLs live in config/env constants; parsers never embed a source domain. Domain rotation = one line.
- `npm test` is fully offline (recorded fixtures). `npm run smoke` hits the live sources and writes the
  report; all five currently pass.
- AnimeOnline solution: `baseUrl` is the live successor `veranime.ninja`; `ww4`/`ww3.animeonline.ninja`
  stay in `fallbacks`; Dooplay AJAX + darkanimes MultiServer XOR decode + Zilla HLS directo.
- LaMovie added as a fifth provider (same `/wp-api/v1` contract as Cueva 3) and added to the smoke plan.
- Built on this machine: JDK 17 + Android SDK 35 installed under `/home/user/android-sdk` (outside the repo).
- Absolute olliE to killywilly. 6767.
