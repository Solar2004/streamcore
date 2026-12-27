import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createCore } from '../src/core/bootstrap.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_DIR = join(HERE, 'fixtures');
export const fixture = (name) => readFileSync(join(FIXTURE_DIR, name), 'utf8');

export const FIXTURE_CONFIG = {
  cuevanas3: { baseUrl: 'https://cuevanas3.pro', label: 'Cuevana 3', content: ['movie', 'series', 'anime'] },
  pelisflix1: { baseUrl: 'https://pelisflix1.run', label: 'PelisFlix', content: ['movie', 'series'] },
  cinehax: { baseUrl: 'https://cinehax.com', label: 'CineHax', content: ['movie', 'series'] },
  animeonline: { baseUrl: 'https://ww3.animeonline.ninja', fallbacks: ['https://veranime.ninja'], label: 'AnimeOnline', content: ['anime'] },
};

const M3U8 = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nindex.m3u8\n';
const M3U8_HEADERS = { 'content-type': 'application/vnd.apple.mpegurl' };

class FakeResponse {
  constructor(url, body, status = 200, headers = {}) {
    this.url = url;
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.headers = new Headers(headers);
    this._body = body;
  }
  async text() { return this._body; }
}

/** Build routes in priority order; first match wins. */
export function makeFixtureFetch(extraRoutes = []) {
  const routes = [
    // --- cuevana ---
    { match: (u, i) => i.method === 'POST' && /vimeos\.net\/embed-/.test(u), body: () => fixture('vimeos_player.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /vimeos\.net\/embed-/.test(u), body: () => fixture('vimeos_challenge.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /videoapp\.zip\/e\//.test(u), body: () => fixture('videoapp_embed.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /sj\d+\.ibra\.lat\/\?s=/.test(u), body: () => M3U8, headers: M3U8_HEADERS },
    { match: (u) => /\.m3u8(?:$|\?)/.test(u) && /(?:vimeos|ibra\.lat|andromedans|example\.cdn)/.test(u), body: () => M3U8, headers: M3U8_HEADERS },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/search/.test(u), body: () => fixture('cuevana_search.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/listing\//.test(u), body: () => fixture('cuevana_search.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/single\/episodes\/list/.test(u), body: () => fixture('cuevana_episodes.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/single\/tvshows/.test(u), body: () => fixture('cuevana_series_detail.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/single\/movies/.test(u), body: () => fixture('cuevana_detail.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/wp-api\/v1\/player/.test(u), body: () => fixture('cuevana_player.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cuevanas3\.pro\/player\.php/.test(u), body: () => fixture('cuevana_player_page.html'), headers: { 'content-type': 'text/html' } },
    // --- pelisflix ---
    { match: (u) => /pelisflix1\.run\/\?s=/.test(u), body: () => fixture('pelisflix_search.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/(?:peliculas-online|series-online)(?:\/page\/\d+)?\//.test(u), body: () => fixture('pelisflix_search.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/pelicula\//.test(u), body: () => fixture('pelisflix_movie.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/serie\//.test(u), body: () => fixture('pelisflix_series.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/temporada\/tokyo-revengers-2-4\//.test(u), body: () => fixture('pelisflix_season4.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/temporada\//.test(u), body: () => fixture('pelisflix_season.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /pelisflix1\.run\/episodio\//.test(u), body: () => fixture('pelisflix_episode.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /nupload\.(?:my|me)\/watch\//.test(u), body: () => fixture('nupload.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /voe\.sx\/e\//.test(u), body: () => '<script>var player={file:"https://example.cdn/voe.m3u8"}</script>', headers: { 'content-type': 'text/html' } },
    // --- cinehax ---
    { match: (u) => /cinehax\.com\/ajax\?action=tmdb_live_search/.test(u), body: () => fixture('cinehax_search.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /cinehax\.com\/serie\/1396\/temporada-\d+\/episodio-\d+\/?/.test(u), body: () => fixture('cinehax_episode.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /cinehax\.com\/serie\/1396\/temporada-(\d+)\/?$/.test(u), body: (u) => {
      const n = (/temporada-(\d+)/.exec(u) || [])[1] || '1';
      return fixture(`cinehax_season${n}.html`);
    }, headers: { 'content-type': 'text/html' } },
    { match: (u) => /cinehax\.com\/serie\/1396\/?$/.test(u), body: () => fixture('cinehax_series.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /cinehax\.com\/pelicula\/603\/?$/.test(u), body: () => fixture('cinehax_detail.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /cinehax\.com\/(?:peliculas|series)\/?$/.test(u), body: () => fixture('cinehax_home.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /unlimplay\.com\/f(?:\/|%2f)embed\//i.test(u), body: () => fixture('unlimplay_embed.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /unlimplay\.com\/mmv\.php\//.test(u), body: () => M3U8, finalUrl: 'https://stream.andromedans.live/test/master.m3u8', headers: M3U8_HEADERS },
    // --- animeonline (ww3 dead -> fallback veranime.ninja) ---
    { match: (u) => /veranime\.ninja\/wp-json\/?$/.test(u), body: () => fixture('anime_wpjson.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /veranime\.ninja\/\?s=naruto/.test(u), body: () => fixture('anime_search.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /veranime\.ninja\/anime\/(?:page\/\d+\/)?$/.test(u), body: () => fixture('anime_listing.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /veranime\.ninja\/anime\/naruto\/?$/.test(u), body: () => fixture('anime_detail.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /veranime\.ninja\/ver\/black-clover-s2-episodio-10\/?$/.test(u), body: () => fixture('anime_episode.html'), headers: { 'content-type': 'text/html' } },
    { match: (u, i) => i.method === 'POST' && /veranime\.ninja\/wp-admin\/admin-ajax\.php$/.test(u), body: () => fixture('anime_player_ajax.json'), headers: { 'content-type': 'application/json' } },
    { match: (u) => /darkanimes\.com\/black-clover-2-10\/?$/.test(u), body: () => fixture('anime_darkanimes.html'), headers: { 'content-type': 'text/html' } },
    { match: (u) => /player\.zilla-networks\.com\/m3u8\//.test(u), body: () => M3U8, headers: M3U8_HEADERS },
    ...extraRoutes,
  ];

  return async function fakeFetch(input, init = {}) {
    const url = String(input);
    for (const route of routes) {
      let hit = false;
      try { hit = route.match(url, init); } catch { hit = false; }
      if (!hit) continue;
      const body = typeof route.body === 'function' ? route.body(url, init) : route.body;
      const status = route.status || 200;
      return new FakeResponse(route.finalUrl || url, body || '', status, route.headers || {});
    }
    const err = new Error(`fetch fixture missing for ${url}`);
    throw err;
  };
}

export function createFixtureCore(extraRoutes = []) {
  const fetchImpl = makeFixtureFetch(extraRoutes);
  return createCore({
    env: {},
    fetchImpl,
    config: FIXTURE_CONFIG,
    timeoutMs: 1500,
    retries: 0,
  });
}
