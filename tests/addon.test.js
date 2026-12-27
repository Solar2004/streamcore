import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureCore } from './helpers.js';
import { FIXTURE_CONFIG } from './helpers.js';
import { createAddonServer } from '../src/stremio/server.js';

async function withServer(fn) {
  const { core } = createFixtureCore();
  const server = createAddonServer({ core, config: FIXTURE_CONFIG, env: {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try { await fn(base); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

const getJson = async (url) => {
  const res = await fetch(url);
  const body = await res.json();
  return { status: res.status, body, headers: res.headers };
};

test('manifest declares four sources, catalogs, resources and id prefixes', async () => {
  await withServer(async (base) => {
    const { status, body, headers } = await getJson(`${base}/manifest.json`);
    assert.equal(status, 200);
    assert.equal(headers.get('access-control-allow-origin'), '*');
    assert.ok(Array.isArray(body.resources));
    for (const r of ['catalog', 'meta', 'stream']) assert.ok(body.resources.includes(r));
    assert.deepEqual(body.types.sort(), ['movie', 'series']);
    for (const p of ['cuevanas3:', 'pelisflix1:', 'cinehax:', 'animeonline:']) assert.ok(body.idPrefixes.includes(p));
    const ids = body.catalogs.map((c) => c.id);
    for (const id of ['cuevanas3-movies', 'cuevanas3-series', 'cuevanas3-anime', 'pelisflix1-movies', 'pelisflix1-series', 'cinehax-movies', 'cinehax-series', 'animeonline-anime']) {
      assert.ok(ids.includes(id), `missing catalog ${id}`);
    }
    for (const cat of body.catalogs) {
      assert.equal(cat.type, cat.id.includes('-movies') ? 'movie' : 'series');
      assert.ok(cat.extra.some((e) => e.name === 'search'));
    }
  });
});

test('catalog listing works per source, including the animeonline fallback', async () => {
  await withServer(async (base) => {
    const c = await getJson(`${base}/catalog/movie/cuevanas3-movies.json`);
    assert.equal(c.status, 200);
    assert.equal(c.body.metas.length, 3);
    assert.equal(c.body.metas[0].id, 'cuevanas3:movies:matrix-resurrecciones-2021');
    assert.equal(c.body.metas[0].type, 'movie');

    const search = await getJson(`${base}/catalog/movie/cuevanas3-movies/search=matrix.json`);
    assert.equal(search.body.metas.length, 3);

    const cine = await getJson(`${base}/catalog/movie/cinehax-movies.json`);
    assert.ok(cine.body.metas.length > 20);
    assert.equal(cine.body.metas[0].type, 'movie');

    const anime = await getJson(`${base}/catalog/series/animeonline-anime.json`);
    assert.equal(anime.status, 200);
    assert.ok(anime.body.metas.length >= 10);
    assert.equal(anime.body.metas[0].type, 'series');

    const animeSearch = await getJson(`${base}/catalog/series/animeonline-anime/search=naruto.json`);
    assert.ok(animeSearch.body.metas.some((m) => m.id === 'animeonline:series:naruto'));
  });
});

test('meta returns videos for series and direct meta for movies', async () => {
  await withServer(async (base) => {
    const movie = await getJson(`${base}/meta/movie/cuevanas3:movies:matrix-resurrecciones-2021.json`);
    assert.equal(movie.body.meta.id, 'cuevanas3:movies:matrix-resurrecciones-2021');
    assert.equal(movie.body.meta.type, 'movie');
    assert.equal(movie.body.meta.name, 'Matrix resurrecciones (2021)');
    assert.equal(movie.body.meta.videos, undefined);

    const series = await getJson(`${base}/meta/series/cuevanas3:tvshows:the-lowdown-2025.json`);
    assert.equal(series.body.meta.type, 'series');
    assert.equal(series.body.meta.videos.length, 16);
    assert.equal(series.body.meta.videos[0].season, 1);
    assert.equal(series.body.meta.videos[0].episode, 1);
    assert.equal(series.body.meta.videos[0].seriesId, 'cuevanas3:tvshows:the-lowdown-2025');

    const pp = await getJson(`${base}/meta/series/cinehax:series:1396.json`);
    assert.ok(pp.body.meta.videos.length > 50);
    assert.equal(pp.body.meta.videos[0].id, 'cinehax:episode:1396:1:1');
  });
});

test('stream endpoint returns playable URLs, attribution and proxy headers', async () => {
  await withServer(async (base) => {
    const movie = await getJson(`${base}/stream/movie/cuevanas3:movies:matrix-resurrecciones-2021.json`);
    assert.equal(movie.status, 200);
    assert.equal(movie.body.streams.length, 1);
    const s = movie.body.streams[0];
    assert.match(s.url, /\.m3u8/);
    assert.match(s.name, /^Cuevana 3/);
    assert.equal(s.behaviorHints.proxyHeaders.request['X-XVS-Playback'].length, 64);
    assert.equal(s.behaviorHints.proxyHeaders.request.Referer, 'https://cuevanas3.pro/');

    const episode = await getJson(`${base}/stream/series/cinehax:episode:1396:1:1.json`);
    assert.ok(episode.body.streams.length >= 1);
    assert.match(episode.body.streams[0].name, /CineHax/);
    assert.match(episode.body.streams[0].url, /\.m3u8/);

    const pelis = await getJson(`${base}/stream/movie/pelisflix1:movie:matrix-resurrections-kypq.json`);
    assert.ok(pelis.body.streams.length >= 2);

    const anime = await getJson(`${base}/stream/series/animeonline:episode:black-clover-s2-episodio-10.json`);
    assert.ok(anime.body.streams.length >= 1);
    assert.match(anime.body.streams[0].name, /AnimeOnline/);
    assert.match(anime.body.streams[0].url, /zilla-networks/);

    const dead = await getJson(`${base}/stream/series/animeonline:episode:not-in-fixture.json`);
    assert.equal(dead.status, 200);
    assert.deepEqual(dead.body, { streams: [] });
  });
});

test('CloudStream bridge API wraps results and errors without stacks', async () => {
  await withServer(async (base) => {
    const search = await getJson(`${base}/api/ext/search?source=cinehax&q=matrix`);
    assert.equal(search.status, 200);
    assert.equal(search.body.ok, true);
    assert.equal(search.body.data.items[0].id, 'cinehax:movie:603');

    const catalog = await getJson(`${base}/api/ext/catalog?source=pelisflix1&kind=series&page=1`);
    assert.equal(catalog.body.ok, true);
    assert.ok(catalog.body.data.items.length > 0);

    const detail = await getJson(`${base}/api/ext/detail?source=cuevanas3&id=${encodeURIComponent('cuevanas3:movies:matrix-resurrecciones-2021')}`);
    assert.equal(detail.body.ok, true);
    assert.equal(detail.body.data.item.title, 'Matrix resurrecciones (2021)');

    const eps = await getJson(`${base}/api/ext/episodes?source=cinehax&id=${encodeURIComponent('cinehax:series:1396')}`);
    assert.equal(eps.body.ok, true);
    assert.ok(eps.body.data.episodes.length >= 60);

    const streams = await getJson(`${base}/api/ext/streams?source=cinehax&id=${encodeURIComponent('cinehax:movie:603')}&probe=1`);
    assert.equal(streams.body.ok, true);
    assert.equal(streams.body.data.streams.length, 1);
    assert.match(streams.body.data.streams[0].url, /\.m3u8/);

    const bad = await getJson(`${base}/api/ext/search?source=nope&q=x`);
    assert.equal(bad.status, 400);
    assert.equal(bad.body.ok, false);
    assert.equal(bad.body.error.code, 'BAD_REQUEST');
    assert.equal(JSON.stringify(bad.body).includes('at '), false);

    const animeSearch = await getJson(`${base}/api/ext/search?source=animeonline&q=naruto`);
    assert.equal(animeSearch.status, 200);
    assert.equal(animeSearch.body.ok, true);
    assert.ok(animeSearch.body.data.items.some((x) => x.id === 'animeonline:series:naruto'));

    const all = await getJson(`${base}/api/ext/search-all?q=matrix`);
    assert.equal(all.status, 200);
    assert.equal(all.body.ok, true);
    assert.ok(all.body.data.results.some((r) => r.sourceId === 'cuevanas3' && r.ok));
  });
});

test('unknown routes and non-GET return bounded errors', async () => {
  await withServer(async (base) => {
    const missing = await getJson(`${base}/nope`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.ok, false);
    const post = await fetch(`${base}/manifest.json`, { method: 'POST' });
    assert.equal(post.status, 405);
    const body = await post.json();
    assert.equal(body.ok, false);
  });
});
