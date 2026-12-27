import test from 'node:test';
import assert from 'node:assert/strict';
import { createCore } from '../src/core/bootstrap.js';
import { createFixtureCore, makeFixtureFetch, fixture, FIXTURE_CONFIG } from './helpers.js';
import { CoreError, ErrorCode } from '../src/core/errors.js';

test('cuevanas3 adapter: search, catalog, detail, episodes, resolved streams', async () => {
  const { core } = createFixtureCore();

  const search = await core.search('cuevanas3', 'matrix');
  assert.equal(search.length, 3);
  assert.equal(search[0].id, 'cuevanas3:movies:matrix-resurrecciones-2021');
  assert.equal(search[0].type, 'movie');
  assert.equal(search[0].year, 2021);
  assert.match(search[0].poster, /^https:\/\/cuevanas3\.pro\/wp-content\/uploads\//);

  const main = await core.getMainPage('cuevanas3', 'movie', 1);
  assert.ok(main.length >= 1);
  const anime = await core.getMainPage('cuevanas3', 'anime', 1);
  assert.ok(anime.length >= 1);
  assert.equal(anime[0].isAnime, true);

  const detail = await core.getDetails('cuevanas3', 'cuevanas3:movies:matrix-resurrecciones-2021');
  assert.equal(detail.title, 'Matrix resurrecciones (2021)');
  assert.equal(detail.type, 'movie');
  assert.match(detail.poster, /3d4d6dff/);

  const series = await core.getDetails('cuevanas3', 'cuevanas3:tvshows:the-lowdown-2025');
  assert.equal(series.title, 'The Lowdown (2025)');
  assert.equal(series.type, 'series');

  const eps = await core.getEpisodes('cuevanas3', 'cuevanas3:tvshows:the-lowdown-2025');
  assert.equal(eps.length, 16);
  assert.equal(eps[0].season, 1);
  assert.equal(eps[0].episode, 1);
  assert.equal(eps[0].id, 'cuevanas3:episode:34132:the-lowdown-temporada-1-episodio-1');

  const movieStreams = await core.getStreams('cuevanas3', 'cuevanas3:movies:matrix-resurrecciones-2021', { probe: true });
  assert.ok(movieStreams.sources.length >= 1);
  assert.equal(movieStreams.streams.length, 1);
  assert.match(movieStreams.streams[0].url, /\.m3u8/);
  assert.equal(movieStreams.streams[0].headers['X-XVS-Playback'].length, 64);

  const epStreams = await core.getStreams('cuevanas3', eps[0].id, { probe: true, maxStreams: 4 });
  assert.ok(epStreams.sources.length >= 1);
  assert.ok(epStreams.streams.length >= 1);
  assert.match(epStreams.streams[0].url, /\.m3u8/);
});

test('pelisflix1 adapter: search, catalog pagination, detail, episodes, resolved streams', async () => {
  const { core } = createFixtureCore();

  const search = await core.search('pelisflix1', 'matrix');
  assert.ok(search.length >= 10);
  assert.ok(search.every((x) => x.id.startsWith('pelisflix1:') && (x.type === 'movie' || x.type === 'series')));
  const matrix = search.find((x) => /Matrix/i.test(x.title) && x.type === 'movie');
  assert.ok(matrix);
  assert.match(matrix.poster, /^https:\/\//);

  const page2 = await core.getMainPage('pelisflix1', 'movie', 2);
  assert.ok(page2.length >= 1);
  const seriesPage = await core.getMainPage('pelisflix1', 'series', 1);
  assert.ok(seriesPage.length >= 1);
  assert.equal(seriesPage[0].type, 'series');

  const movie = await core.getDetails('pelisflix1', 'pelisflix1:movie:matrix-resurrections-kypq');
  assert.ok(movie.title.length > 2);
  assert.ok(movie.synopsis.length > 10);
  assert.match(movie.poster, /^https:\/\//);

  const series = await core.getDetails('pelisflix1', 'pelisflix1:series:tokyo-revengers-2');
  assert.equal(series.type, 'series');
  assert.ok(series.seasons.length >= 1);

  const eps = await core.getEpisodes('pelisflix1', 'pelisflix1:series:tokyo-revengers-2');
  assert.equal(eps.length, 13);
  assert.equal(eps[0].season, 1);
  assert.equal(eps[0].episode, 3);
  assert.equal(eps[0].id, 'pelisflix1:episode:tokyo-revengers-2-1x3');

  const movieStreams = await core.getStreams('pelisflix1', movie.id, { probe: true });
  assert.ok(movieStreams.sources.length >= 2);
  assert.ok(movieStreams.streams.length >= 1);
  assert.ok(movieStreams.streams.some((s) => /sj\d\.ibra\.lat|example\.cdn/.test(s.url)));
  assert.ok(movieStreams.streams.every((s) => s.container === 'hls'));
  // ibra.lat 403s segments unless the player sends browser UA + Origin + Referer.
  const ibraStreams = movieStreams.streams.filter((s) => /ibra\.lat/.test(s.url));
  assert.ok(ibraStreams.length >= 1);
  assert.ok(ibraStreams.every((s) => s.headers['User-Agent'] && s.headers.Origin === 'https://pelisflix1.run'));

  const epStreams = await core.getStreams('pelisflix1', eps[0].id, { probe: true, maxStreams: 3 });
  assert.ok(epStreams.streams.length >= 1);
  assert.match(epStreams.streams[0].url, /\.ibra\.lat|example\.cdn/);
});

test('cinehax adapter: search, catalog, detail, episodes, resolved streams', async () => {
  const { core } = createFixtureCore();

  const search = await core.search('cinehax', 'matrix');
  assert.ok(search.length >= 10);
  assert.equal(search[0].id, 'cinehax:movie:603');
  assert.equal(search[0].title, 'Matrix');
  assert.equal(search[0].year, 1999);
  assert.match(search[0].poster, /^https:\/\/image\.tmdb\.org\//);

  const movies = await core.getMainPage('cinehax', 'movie', 1);
  assert.ok(movies.length > 20);
  assert.ok(movies.every((x) => x.type === 'movie'));
  const seriesPage = await core.getMainPage('cinehax', 'series', 1);
  assert.ok(seriesPage.length > 20);
  assert.ok(seriesPage.every((x) => x.type === 'series'));

  const movie = await core.getDetails('cinehax', 'cinehax:movie:603');
  assert.equal(movie.title, 'Matrix');
  assert.equal(movie.year, 1999);
  assert.match(movie.poster, /^https:\/\/image\.tmdb\.org\//);

  const series = await core.getDetails('cinehax', 'cinehax:series:1396');
  assert.equal(series.title, 'Breaking Bad');
  assert.equal(series.type, 'series');

  const eps = await core.getEpisodes('cinehax', 'cinehax:series:1396');
  assert.ok(eps.length >= 60);
  assert.equal(eps[0].id, 'cinehax:episode:1396:1:1');
  assert.equal(eps[0].season, 1);
  assert.equal(eps[0].episode, 1);
  assert.ok(eps.every((e) => e.title && e.title.length > 0));

  const movieSources = await core.getStreamSources('cinehax', 'cinehax:movie:603');
  assert.equal(movieSources.length, 1);
  assert.match(movieSources[0].url, /unlimplay\.com\/f\/embed\/movie\/603/);

  const movieStreams = await core.getStreams('cinehax', 'cinehax:movie:603', { probe: true });
  assert.ok(movieStreams.streams.length >= 1);
  assert.ok(movieStreams.streams.some((s) => /stream\.andromedans\.live\/.*master\.m3u8/.test(s.url)));
  assert.ok(movieStreams.streams.every((s) => s.container === 'hls'));

  const epStreams = await core.getStreams('cinehax', eps[0].id, { probe: true, maxStreams: 2 });
  assert.ok(epStreams.streams.length >= 1);
});

test('animeonline adapter falls back to veranime.ninja and resolves HLS', async () => {
  const { core, adapters } = createFixtureCore();
  const adapter = adapters.get('animeonline');
  assert.deepEqual(adapter.getBaseCandidates(), ['https://ww3.animeonline.ninja', 'https://veranime.ninja']);

  const search = await core.search('animeonline', 'naruto');
  assert.equal(search.length, 5);
  const naruto = search.find((x) => x.key === 'naruto');
  assert.ok(naruto);
  assert.equal(naruto.id, 'animeonline:series:naruto');
  assert.equal(naruto.year, 2002);
  assert.match(naruto.poster, /^https:\/\/image\.tmdb\.org\//);
  assert.equal(adapter.baseUrl, 'https://veranime.ninja');

  const main = await core.getMainPage('animeonline', 'anime', 1);
  assert.ok(main.length >= 10);
  assert.ok(main.every((x) => x.id.startsWith('animeonline:series:') && x.isAnime));

  const detail = await core.getDetails('animeonline', naruto.id);
  assert.equal(detail.title, 'Naruto');
  assert.equal(detail.year, 2002);
  assert.ok(detail.synopsis.includes('zorro demonio'));

  const eps = await core.getEpisodes('animeonline', naruto.id);
  assert.equal(eps.length, 220);
  assert.equal(eps[0].id, 'animeonline:episode:naruto-episodio-1');
  assert.equal(eps[0].season, 1);
  assert.equal(eps[0].episode, 1);

  const episodeId = 'animeonline:episode:black-clover-s2-episodio-10';
  const sources = await core.getStreamSources('animeonline', episodeId);
  assert.ok(sources.length >= 10);
  assert.match(sources[0].url, /player\.zilla-networks\.com\/m3u8\//);
  assert.match(sources[0].label, /Zilla-networks/);

  const streams = await core.getStreams('animeonline', episodeId, { probe: true, maxStreams: 3 });
  assert.ok(streams.streams.length >= 1);
  assert.match(streams.streams[0].url, /player\.zilla-networks\.com\/m3u8\//);
  assert.equal(streams.streams[0].container, 'hls');
});

test('animeonline: darkanimes Cloudflare challenge falls back to proxy HTML', async () => {
  const fixtureFetch = makeFixtureFetch();
  const cfPage = '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>';
  const fetchImpl = async (url, init = {}) => {
    const s = String(url);
    if (/darkanimes-com\.translate\.goog/.test(s)) {
      return { url: s, status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => fixture('anime_darkanimes.html') };
    }
    if (s.startsWith('https://r.jina.ai/')) {
      return { url: s, status: 200, ok: true, headers: new Headers({ 'content-type': 'text/plain' }), text: async () => fixture('anime_darkanimes.html') };
    }
    if (/darkanimes\.com/.test(s)) {
      return { url: s, status: 403, ok: false, headers: new Headers({ 'content-type': 'text/html' }), text: async () => cfPage };
    }
    return fixtureFetch(url, init);
  };
  const { core } = createCore({ env: {}, fetchImpl, config: FIXTURE_CONFIG, timeoutMs: 1500, retries: 0 });
  const sources = await core.getStreamSources('animeonline', 'animeonline:episode:black-clover-s2-episodio-10');
  assert.ok(sources.length >= 10);
  assert.match(sources[0].url, /player\.zilla-networks\.com\/m3u8\//);
});

test('unparseable upstream pages return empty results, not exceptions', async () => {
  const htmlFetch = async (url) => ({
    url: String(url), status: 200, ok: true,
    headers: new Headers({ 'content-type': 'text/html' }),
    text: async () => '<html><body>totally different markup</body></html>',
  });
  const { core } = createCore({ env: {}, fetchImpl: htmlFetch, config: FIXTURE_CONFIG, timeoutMs: 500, retries: 0 });

  assert.deepEqual(await core.search('pelisflix1', 'matrix'), []);
  assert.deepEqual(await core.search('cinehax', 'matrix'), []);
  assert.deepEqual(await core.search('cuevanas3', 'matrix'), []);
  assert.deepEqual(await core.getMainPage('pelisflix1', 'movie', 1), []);
  assert.deepEqual(await core.getMainPage('cinehax', 'movie', 1), []);
  assert.deepEqual(await core.getMainPage('cuevanas3', 'movie', 1), []);
});

test('partial upstream failure does not break other sources', async () => {
  const { http } = createFixtureCore();
  const fixtureFetch = http.fetchImpl;
  const flakyFetch = async (url, init) => {
    const s = String(url);
    if (/pelisflix1\.run|cinehax\.com|animeonline/.test(s)) throw new Error('simulated outage');
    return fixtureFetch(url, init);
  };
  const { core } = createCore({ env: {}, fetchImpl: flakyFetch, config: FIXTURE_CONFIG, timeoutMs: 500, retries: 0 });
  const results = await core.searchAll('matrix');
  const bySource = Object.fromEntries(results.map((r) => [r.sourceId, r]));

  assert.equal(bySource.cuevanas3.ok, true);
  assert.ok(bySource.cuevanas3.items.length > 0);
  assert.equal(bySource.pelisflix1.ok, false);
  assert.equal(bySource.pelisflix1.error.code, ErrorCode.SOURCE_UNAVAILABLE);
  assert.equal(bySource.cinehax.ok, false);
  assert.equal(bySource.animeonline.ok, false);
  for (const r of results) {
    if (!r.ok) assert.equal(r.error.stack, undefined);
  }
});

test('unknown source and foreign id fail closed', async () => {
  const { core } = createFixtureCore();
  await assert.rejects(() => core.search('nope', 'x'), (e) => e instanceof CoreError && e.code === ErrorCode.UNSUPPORTED);
  await assert.rejects(
    () => core.getDetails('pelisflix1', 'cuevanas3:movies:matrix-resurrecciones-2021'),
    (e) => e instanceof CoreError && e.code === ErrorCode.BAD_REQUEST
  );
});
