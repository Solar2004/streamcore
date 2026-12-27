# Phase 1 — Source Recon & Adapter Contracts

Recon date: **2026-12-27**. Every probe used a desktop Chrome UA with `Accept-Language: es-ES,es;q=0.9`.
Base URLs are config values (`config/sources.json` / `SC_BASE_*`), never literals in adapter logic.

| Source ID | Base URL | Type | Status |
|---|---|---|---|
| `cuevanas3` | `https://cuevanas3.pro` | Movies / series / anime (ES) | live |
| `pelisflix1` | `https://pelisflix1.run` | Movies / series (ES) | live |
| `cinehax` | `https://cinehax.com` | Movies / series (ES) | live |
| `animeonline` | `https://ww3.animeonline.ninja` | Anime | **DNS NXDOMAIN** on 2026-12-27 (apex zone not delegated) |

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

## 4. `animeonline` — AnimeOnline Ninja (unreachable)

**Observed:** on 2026-12-27 the requested real domain `https://ww3.animeonline.ninja` (and `ww1`, `ww2`, `ww4`, apex `animeonline.ninja`) returns authoritative **NXDOMAIN** (`Status: 3`, authority `ninja.` SOA) from both Cloudflare and Google DNS-over-HTTPS — the zone has no nameserver delegation, so this is not a local resolver problem. Web search showed community reports of the site being down. No HTML/API fixture could be recorded.

**Cloudflare note:** when the domain returns, `animeonline` is expected to sit behind a Cloudflare challenge. The core sends operator-supplied cookies from `config/cookies.json` / `SC_COOKIES_FILE` / `SC_COOKIES_JSON` (parent-domain keys also match subdomains) and can match `SC_USER_AGENT`. A `cf_clearance` token is bound to the solving browser's IP + UA; it must be minted from the same egress the core uses, or the operator needs a browser automation/clearance worker. Cookie injection is implemented; a challenge solver is not.

**Adapter implemented (best-effort, unverified):**
- Search: WP REST `GET /wp-json/wp/v2/search?search={q}&per_page=24` → rows `{title, url, subtype}`; fallback `GET /?s={q}` parsing `article` → `a[href]` matching `/anime|animes|serie|series|ver|pelicula/{slug}/`, `h2/h3`, `img`.
- Listing: `GET /` (and `/page/{n}/`) with the same generic card parser.
- Detail: tries `/anime/{slug}/`, `/serie/{slug}/`, `/series/{slug}/` (or `/pelicula|anime|ver/`), reads `<h1>`/`<title>`, `og:image`, `meta description`.
- Episodes: anchors matching `/episodio|capitulo|episode/...`; season/episode parsed from `temporada N`, `SxE`, or `episode-N`.
- Streams: `iframe[data-src|src]` or `div[data-url]` (base64 accepted) → shared embed resolver (generic direct-media + packer + nested iframe).

**Domain rotation:** set `SC_BASE_ANIMEONLINE` (or `config/sources.json → animeonline.baseUrl`). No code change. Every catalog/API call returns a bounded `SOURCE_UNAVAILABLE` error and the Stremio surface returns empty arrays for this source; other sources stay unaffected.

**Known failure modes:** everything until the host is reachable; selectors are guesses based on the WordPress patterns the other sources use and have not been validated against live HTML. Treat as a scaffold that needs one live recon pass once a working domain is known.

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
