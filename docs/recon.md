# Phase 1 — Source Recon & Adapter Contracts

Recon date: **2026-12-27**. Every probe used a desktop Chrome UA with `Accept-Language: es-ES,es;q=0.9`.
Base URLs are config values (`config/sources.json` / `SC_BASE_*`), never literals in adapter logic.

| Source ID | Base URL | Type | Status |
|---|---|---|---|
| `cuevanas3` | `https://cuevanas3.pro` | Movies / series / anime (ES) | live |
| `pelisflix1` | `https://pelisflix1.run` | Movies / series (ES) | live |
| `cinehax` | `https://cinehax.com` | Movies / series (ES) | live |
| `animeonline` | `https://ww3.animeonline.ninja` + fallback `https://veranime.ninja` | Anime | primary NXDOMAIN; **live via fallback `veranime.ninja`** (2026-12-27) |

---

## 1. `cuevanas3` — Cuevana 3

**Stack:** WordPress 7.1.4 + React SPA theme (`wp-content/themes/cuevana`), LiteSpeed cache, Cloudflare edge.
The HTML shell exposes `window.siteConfig.apiUrl = /wp-json/wpf/v1` and `fastApi = /wp-api/v1`.
No browser is needed: all catalog data comes from `fastApi`.

### Endpoints

| Purpose | Method + path | Params | Reply map |
|---|---|---|---|
| Search | `GET /wp-api/v1/search` | `q`, `page=1`, `postType=any`, `postsPerPage=24` | `data.posts[]` + `data.pagination` |
| Listing | `GET /wp-api/v1/listing/{nativeType}` | `page`, `orderBy=modified`, `order=desc`, `postType={nativeType}`, `postsPerPage=24` | `data.posts[]` |
| Detail | `GET /wp-api/v1/single/{nativeType}` | `slug`, `postType={nativeType}` | `data` = one post object |
| Episode list | `GET /wp-api/v1/single/episodes/list` | `_id` (series post id), `season`, `page=1`, `postsPerPage=100` | `data.posts[]`, `data.seasons[]`, `data.pagination` |
| Players | `GET /wp-api/v1/player` | `postId` (movie `_id` or episode `_id`) | `data.embeds[]`, `data.downloads[]` |

`nativeType` values: `movies`, `tvshows`, `animes`.

**Post fields:** `_id`, `title`, `overview`, `slug`, `type`, `release_date`, `images.poster|backdrop|logo`, `poster`, `runtime`, `rating`, `genres`.
**Search quirk:** the default search scope only returns movies when `postType` is omitted. The SPA always sends `postType=any|movies|tvshows|animes`; the adapter sends `postType=any`. A no-hit reply is `{"error":true,"message":"empty"}` (HTTP 200) and is mapped to `[]`.
**Episode fields:** `_id`, `title`, `slug`, `season_number`, `episode_number`, `overview`, `still_path`, `show_id`.
**Poster URL:** `images.poster` is relative (`/thumbs/...webp`) under `${baseUrl}/wp-content/uploads`; TMDB paths fall back to `https://image.tmdb.org/t/p/w500`. Episode stills use `https://image.tmdb.org/t/p/w300`.

### Playback chain

1. `/player?postId={id}` → `embeds[]`, each `{language, quality, server, url}` where `url = {baseUrl}/player.php?t={token}&server=vimeos|videoapp`.
2. `player.php` returns a small HTML page with one `<iframe>`:
   - `https://vimeos.net/embed-{fileCode}.html[?cf=JWT]`, or
   - `https://videoapp.zip/e/{type}/{tmdbId}` → that page contains the signed `vimeos.net/embed-...` URL.
3. `vimeos.net/embed-...` first returns a “Loading video…” page with an auto-submit POST form:
   `op=embed`, `file_code`, `pg_challenge`, `pg_credential`, `pg_context`, `pg_retry_ticket`.
   POST to the same URL with `Origin: https://vimeos.net` and the embed URL as `Referer`.
4. The 200 reply contains `"pgRuntimeGrant":{"credential":"<64 hex>","url":"https://sNN.vimeos.net/hls2/pg/.../master.m3u8?..."}`.
5. Every HLS request must carry `X-XVS-Playback: <credential>` (the guard script `/js/xvs-playback-guard-02p.js` sets it on XHR). Without the header the edge answers `403`.

### Headers / anti-bot / failure modes

- Required: browser UA, `Referer: {baseUrl}/`, JSON `Accept` for API calls; POST needs `Origin: https://vimeos.net` + `Content-Type: application/x-www-form-urlencoded`.
- Cloudflare is in front but no interactive JS challenge was observed. If one appears, inject cookies via `SC_COOKIES_JSON` (e.g. `cf_clearance`) — no browser automation is built in.
- Failure modes: `empty` search, player token expiry, Vimeos POST `403` on a stale challenge, **expired TLS certificate on edge `s14.vimeos.net`** (observed on the first two episodes of *The Lowdown*; `s11/s13` worked), rate limiting.
- Pagination: search and listing use 1-based `page`; episode list pages until `pagination.current_page == last_page` (cap 20).

---

## 2. `pelisflix1` — PelisFlix

**Stack:** server-rendered WordPress theme, Cloudflare edge. No JS rendering needed for catalog or players (player URLs are embedded as base64 attributes).

### Endpoints & selectors

| Purpose | Path | Selector / map |
|---|---|---|
| Search | `GET /?s={q}` | `article.TPost` → first `a[href]` (`/pelicula/{slug}/` or `/serie/{slug}/`), `h2.Title`, `img[data-src]` (fallback `src`), `div.Description p`; year from `span.Date` when present |
| Movie listing | `GET /peliculas-online/` (+ `/page/{n}/`) | same `article.TPost` cards, filtered to `/pelicula/` |
| Series listing | `GET /series-online/` (+ `/page/{n}/`) | same cards, filtered to `/serie/` |
| Movie detail | `GET /pelicula/{slug}/` | title `h1` (fallback cleaned `<title>`), synopsis `meta[name=description]`, poster first `.Image img[data-src]` / top `article img`, year `span.Date` |
| Series detail | `GET /serie/{slug}/` | same metadata + season links `a[href*="/temporada/"]`, text `Temporada N` |
| Season page | `GET /temporada/{slug}-{season}/` | episode anchors `a[href*="/episodio/{epslug}/"]`; episode number parsed from `{s}x{e}` in slug/text |
| Movie / episode players | player buttons on `/pelicula/{slug}/` or `/episodio/{epslug}/` | `div[data-url]` where `data-url` is base64 of the embed URL; label text inside the same `div` (`LATINO HD • Principal`, `CASTELLANO HD • Waaw`, …) |

**Poster host (recorded):** `https://cnddim.xyz/sys/poster/...` (absolute in `data-src`); season/episode cards use the same theme markup.

### Playback chain

1. Base64 `data-url` decodes to `https://nupload.my/watch/{id}` or `https://voe.sx/e/{id}` (occasionally streamwish/vidhide/hglink mirrors).
2. **Nuupload:** page loads JWPlayer and an obfuscated script:
   - `var <table> = ["<base64>", ...]` (21 entries), each decoded to a string, digits extracted with `\D` stripped, parsed as int, then `- 1712162` → one character of the CDN base URL;
   - `sesz="<token>"`; the playlist is `{base}?s={sesz}` → `#EXTM3U` (observed CDN `sj3/sj4.ibra.lat`).
3. **Voe / others:** fetch embed → direct media regex after optional bounded Dean-Edwards packer unpack (no `eval`); nested iframe one hop max.

### Headers / anti-bot / failure modes

- Required: browser UA; send `Referer: {baseUrl}/` to embeds; Nuupload itself does not need a cookie.
- Cloudflare in front, passive.
- Failure modes: years frequently blank (model allows `null`), series pages sometimes expose only a subset of seasons via links (observed *Tokyo Revengers* listing seasons 1 and 4), dead/expired embeds, label text is site-specific (`Nuuuppp`, `Waaw`).
- Pagination: `/peliculas-online/page/{n}/`, `/series-online/page/{n}/` (1-based; page 1 has no `/page/` suffix).

---

## 3. `cinehax` — CineHax

**Stack:** server-rendered PHP/HTML with TMDB metadata, Cloudflare edge, UnLimPlay embeds. Catalog is server-rendered; live search is a JSON AJAX action.

### Endpoints & selectors

| Purpose | Path | Selector / map |
|---|---|---|
| Live search | `GET /ajax?action=tmdb_live_search&query={q}` | JSON `{success:true,data:[TMDB rows]}`; row fields `id`, `media_type` (`movie|tv`), `title`/`name`, `release_date`/`first_air_date`, `poster_path`, `overview`; send `Referer` + `X-Requested-With: XMLHttpRequest` |
| Listing | `GET /peliculas/`, `GET /series/` (also `/tendencias/`) | `a.cx-card[href]`, `title` attr or `img[alt]`, `img[src]` = TMDB `w342`, `data-cp-rd="YYYY-MM-DD"` |
| Movie detail | `GET /pelicula/{tmdbId}/` | redirects to canonical slug (`/pelicula/603-matrix/`); wrong slug still redirects by ID |
| Series detail | `GET /serie/{tmdbId}/` | same canonicalization; links `/temporada-{s}/episodio-{e}/` |
| Season page | `GET /serie/{id}/temporada-{s}/` | redirects to episode 1 and lists the season's episode anchors |
| Episode page | `GET /serie/{id}/temporada-{s}/episodio-{e}/` | player iframe |
| Metadata | title tag `Ver {Title} ({Year}) ... | CINE HAX`, `meta[property=og:image]` (TMDB `w1280`), `meta[name=description]` |

**Note:** `?s={q}` on the homepage returns the homepage unchanged; `/buscar/...` and `/buscar/.../page/2/` do not exist (404). Listing pagination via `/page/` was not available; `page > 1` returns `[]` deliberately rather than duplicating page 1.

### Playback chain

1. Detail/episode page contains `iframe#cx-main-iframe[data-src]` =
   `https://unlimplay.com/f/embed/movie/{tmdbId}?autoplay=1` or `.../tv/{id}/{season}/{episode}`.
2. Fetch UnLimPlay with `Referer: {baseUrl}/`. HTML embeds a JSON server map with many provider URLs; the primary is
   `"MasterX":"https://unlimplay.com/mmv.php/m/{tmdbId}/0/0/auto/{hash}/index.m3u8"`.
3. `GET` that URL with `Referer: https://unlimplay.com/` and follow redirects → final HLS (`stream.andromedans.live/.../master.m3u8` or `api-encrypted.moviemaster.lat/s/{token}`), decoded from the response body/URL.

### Headers / anti-bot / failure modes

- Required: browser UA, `Referer: {baseUrl}/` for AJAX/detail/unlimplay, `Referer: https://unlimplay.com/` for `mmv.php`.
- Cloudflare passive; no interactive challenge seen.
- Failure modes: no catalog pagination; empty `data` in live search; MasterX redirect occasionally returns an ephemeral token/403 on retry (smoke should be retried before calling it broken); watch page can contain the canonical page URL as a `data-url`, which the adapter filters out; only one UnLimPlay source is exposed per title.
- Mapping: movie/series IDs are TMDB numeric IDs (`cinehax:movie:603`, `cinehax:series:1396`); episodes `cinehax:episode:{seriesId}:{season}:{episode}`.

---

## 4. `animeonline` — AnimeOnline Ninja (primary dead, live successor found)

**Domain findings (2026-12-27):**
- Requested primary `https://ww3.animeonline.ninja` — apex zone `animeonline.ninja` returns authoritative **NXDOMAIN** (`Status: 3`, authority `ninja.` SOA) from both Cloudflare and Google DNS-over-HTTPS for `ww3`, `ww1`, `ww2`, `ww4` and the apex. Not a local resolver issue; zone has no nameserver delegation.
- **Live successor:** `https://veranime.ninja` — page meta literally reads “Anime Ninja o AnimeOnline.ninja”, WordPress 7.2 + Dooplay 2.5.27M theme, same catalog (Naruto, Boruto, Black Clover, …). It serves HTML, `/wp-json/`, episode pages and HLS from this host with no interactive Cloudflare challenge.
- Config keeps `baseUrl: https://ww3.animeonline.ninja` and `fallbacks: ["https://veranime.ninja"]`. The adapter probes each candidate’s `/wp-json/` once, picks the first that answers with WordPress JSON, caches it in `this.baseUrl`, and only fails with `SOURCE_UNAVAILABLE` when all candidates are dead.

**Stack:** WordPress 7.2 + Dooplay theme + DooPlayer (`dooplayer/v2`) + darkanimes.com MultiServer Pro wrapper.
Post types: `tvshows` (anime series, URL `/anime/{slug}/`), `movies` (`/pelicula/{slug}/`), `episodes`, `seasons`.
No JS rendering needed for catalog; players load through AJAX.

### Endpoints & selectors

| Purpose | Path | Selector / map |
|---|---|---|
| Search | `GET /?s={q}` | cards `article` with `.details` + `.title a[href="/anime/{slug}/"]`, `img[src]`, `.year`, `.contenido p` (5 cards for `naruto`) |
| Listing | `GET /anime/` + `/anime/page/{n}/` | grid cards `article.item` → `a[href="/anime/{slug}/"]`, `h3.title`, `img`, `.data span` (year); 10 unique cards on page 1 |
| Detail | `GET /anime/{slug}/` (series), `/pelicula/{slug}/` (movie) | `h1`, `.poster img[itemprop=image]` (TMDB `w185`), synopsis `.wp-content`, date `.date`, season blocks `.se-c` |
| Episodes | inline on detail page | `.se-c` → `li.mark-N` → `.numerando` (`season - episode`), `.episodiotitle a[href="/ver/{epslug}/"]`, `img`, `.date` (Naruto: 4 seasons, 220 episodes) |
| Player option | episode/movie page | `li.dooplay_player_option[data-type="tv|movie"][data-post="{postId}"][data-nume="{nume}"]` (label `MULTISERVER` / `darkanimes.com`) |
| Player AJAX | `POST /wp-admin/admin-ajax.php` (form) | `action=doo_player_ajax&post={postId}&nume={nume}&type=tv|movie` with `Referer` = episode page → `{ embed_url: "https://darkanimes.com/{episode}/", type: "iframe" }` |
| MultiServer page | `GET embed_url` (darkanimes.com) | `<script id="msp-data">` JSON has `pk` (XOR key + language names); `ul.msp-list[data-lang]` → `button.msp-server[data-url][data-id]`; `data-url` is base64 XOR `pk` cycling per byte, decoded URL is a free-host embed (or direct HLS) |

### Playback chain

1. Episode/movie page → DooPlayer AJAX → `embed_url` on `darkanimes.com`.
2. darkanimes page decodes server URLs: `base64_decode(data-url)` XOR `pk.charCodeAt(i % pk.length)` → e.g.
   `https://player.zilla-networks.com/m3u8/{hash}`, `https://voe.sx/e/...`, `https://morencius.com/embed/...`, Dood/FileMoon/StreamTape/Mp4Upload/Uqload/MixDrop…
3. Server list is keyed by language (`Castellano`, `Subtitulado`, `Japones Sub Español`, …); labels become `{language} · {serverName}`.
4. **Direct HLS:** `player.zilla-networks.com/m3u8/{hash}` responds `200 application/x-mpegURL` with `#EXTM3U` (segments `segments/.../{n}.html`, init `init.html`). No `.m3u8` suffix — the shared resolver detects `#EXTM3U` / `mpegurl` content-type after fetch.
5. Direct-playlist servers are sorted to the front before `maxStreams`, so at least Zilla survives even though other free hosts may fail generically.

### Headers / anti-bot / failure modes

- Required: browser UA, `Referer: {activeBase}/` for pages; `Referer` = episode page for `admin-ajax.php`; `X-Requested-With: XMLHttpRequest`.
- Cloudflare is present on `veranime.ninja` but stayed passive; cookie injection (`config/cookies.json`, parent-domain match) is implemented for if/when a challenge appears. `ww3` primary is NXDOMAIN.
- Failure modes: primary candidate dead (handled by fallback probe), episode/movie page without DooPlayer options, AJAX empty, darkanimes XOR key/format change, non-Zilla free hosts unresolved by the generic resolver.
- Pagination: archive `/anime/page/{n}/` (1-based); search is a single HTML page.
- Mapping: `animeonline:series:{slug}`, `animeonline:episode:{episodeSlug}` (episode ids from `/ver/{episodeSlug}/`).

**Cloudflare cookie path (if challenge returns):** `cf_clearance` is bound to the solving browser’s IP + UA. Copy cookies into `config/cookies.json` (or `SC_COOKIES_FILE` / `SC_COOKIES_JSON`), set `SC_USER_AGENT` to the exact UA, run the core on the same egress. The jar matches parent-domain keys. Cookie injection exists; no captcha solver.

---

## 5. Shared embed resolver contract

`src/resolvers/embed.js` is the single link-resolution path used by all adapters.

| Step | Rule |
|---|---|
| Direct media | URL path ends `.m3u8` / `.mp4` (query allowed) → emitted as-is |
| Nuupload | decode every base64 array entry → digits → int − constant from the same script → concat chars → append `?s={sesz}` |
| UnLimPlay | unescape JSON, read key/value pairs, prefer `MasterX` or any `/mmv.php/` URL, follow redirects, accept HLS body/URL |
| Vimeos | auto-submit `pg_challenge` form (same URL, POST, `Origin: https://vimeos.net`), read `pgRuntimeGrant` → URL + `X-XVS-Playback` credential header |
| VideoApp | pull the signed `vimeos.net` URL from the page, then run the Vimeos flow |
| Generic | extract escaped/HTML-encoded `.m3u8`/`.mp4`, optionally bounded packer unpack, else nested iframe (max depth 2) |
| Verification | `probeStream` does a real HTTP GET and requires `#EXTM3U` for HLS (or non-empty body for MP4) |

All resolution attempts are bounded by adapter timeouts and caps; one dead embed never fails the whole candidate list (`core.getStreams` catches per-source and keeps the survivors).
