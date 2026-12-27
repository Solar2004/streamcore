#!/usr/bin/env node
// Live smoke test: query -> detail -> episodes -> stream URL resolved + HTTP reachable.
// Usage:
//   npm run smoke
//   SMOKE_SKIP=animeonline npm run smoke
//   SMOKE_REPORT=docs/smoke-report.json npm run smoke
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createCore } from '../src/core/bootstrap.js';

const env = process.env;
const skip = new Set(String(env.SMOKE_SKIP || '').split(',').map((s) => s.trim()).filter(Boolean));
const only = new Set(String(env.SMOKE_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean));
const requireAll = env.SMOKE_REQUIRE_ALL !== '0';

const PLANS = {
  cuevanas3: { movieQueries: ['matrix', 'dune'], seriesQueries: ['the lowdown', 'breaking bad', 'tokyo revengers'], wantAnime: false },
  pelisflix1: { movieQueries: ['matrix', 'dune'], seriesQueries: ['tokyo revengers', 'breaking bad', 'the lowdown'], wantAnime: false },
  cinehax: { movieQueries: ['matrix', 'dune'], seriesQueries: ['breaking bad', 'the lowdown', 'tokyo revengers'], wantAnime: false },
  animeonline: { movieQueries: [], seriesQueries: ['naruto', 'one piece', 'jujutsu kaisen'], wantAnime: true },
  lamovie: { movieQueries: ['matrix', 'dune'], seriesQueries: ['the lowdown', 'breaking bad'], wantAnime: false },
};

const report = { startedAt: new Date().toISOString(), sources: {}, ok: true };
const log = (...args) => console.log(...args);

function pickMovie(items) {
  return items.find((x) => x.kind === 'movie' && !x.isAnime) || null;
}
function pickSeries(items, wantAnime) {
  const series = items.filter((x) => x.kind === 'series');
  if (wantAnime) return series.find((x) => x.isAnime) || series[0] || null;
  return series.find((x) => !x.isAnime) || null;
}

async function findItem(core, sourceId, queries, picker) {
  for (const q of queries) {
    try {
      const items = await core.search(sourceId, q);
      const found = picker(items);
      if (found) return { query: q, item: found, count: items.length };
    } catch (err) {
      if (err.code === 'UNSUPPORTED') throw err;
    }
  }
  return null;
}

async function runSeriesFlow(core, sourceId, found, result) {
  const { item } = found;
  const detail = await core.getDetails(sourceId, item.id);
  result.series = { id: item.id, title: detail.title, episodes: 0, probedStreams: 0, triedEpisodes: 0 };
  log(`[ok] ${sourceId} series detail ${item.id} -> ${detail.title}`);
  const episodes = await core.getEpisodes(sourceId, item.id);
  if (episodes.length === 0) throw new Error('episodes list empty');
  result.series.episodes = episodes.length;
  log(`[ok] ${sourceId} episodes -> ${episodes.length}`);
  const candidates = episodes.slice(0, 4);
  for (const ep of candidates) {
    result.series.triedEpisodes += 1;
    const g = await core.getStreams(sourceId, ep.id, { probe: true, maxStreams: 4 });
    if (g.streams.length > 0) {
      result.series.probedStreams = g.streams.length;
      result.series.episodeId = ep.id;
      result.series.stream = g.streams[0].url.replace(/\?.*$/, '?…');
      log(`[ok] ${sourceId} episode ${ep.id} -> ${g.streams.length} probed stream(s) ${result.series.stream.slice(0, 100)}`);
      return;
    }
    log(`[warn] ${sourceId} episode ${ep.id} resolved ${g.sources.length} source(s), 0 reachable`);
  }
  throw new Error(`no reachable episode stream in first ${candidates.length} episode(s)`);
}

async function runMovieFlow(core, sourceId, found, result) {
  const { item } = found;
  const detail = await core.getDetails(sourceId, item.id);
  const g = await core.getStreams(sourceId, item.id, { probe: true, maxStreams: 6 });
  result.movie = {
    id: item.id,
    title: detail.title,
    sources: g.sources.length,
    probedStreams: g.streams.length,
    stream: g.streams[0] ? g.streams[0].url.replace(/\?.*$/, '?…') : null,
  };
  log(`[ok] ${sourceId} movie detail ${item.id} -> ${detail.title}`);
  if (g.streams.length === 0) {
    throw new Error(`movie resolved ${g.sources.length} source(s), 0 reachable stream(s)`);
  }
  log(`[ok] ${sourceId} movie stream -> ${g.streams.length} probed, ${result.movie.stream.slice(0, 100)}`);
}

async function runSource(core, sourceId) {
  const plan = PLANS[sourceId];
  const result = { status: 'fail', search: null };
  log(`\n== ${sourceId} ==`);
  try {
    let firstSearch = null;
    for (const q of [...plan.movieQueries, ...plan.seriesQueries]) {
      try {
        const items = await core.search(sourceId, q);
        firstSearch = { query: q, count: items.length };
        result.search = firstSearch;
        log(`[ok] ${sourceId} search "${q}" -> ${items.length}`);
        break;
      } catch (err) {
        log(`[err] ${sourceId} search "${q}" -> ${err.code || 'ERR'}: ${err.message}`);
        throw err;
      }
    }
    if (!firstSearch) throw new Error('no search query available');

    let movieError = null;
    let seriesError = null;

    if (plan.movieQueries.length > 0) {
      const movieFound = await findItem(core, sourceId, plan.movieQueries, pickMovie);
      if (movieFound) {
        try { await runMovieFlow(core, sourceId, movieFound, result); result.movie.query = movieFound.query; }
        catch (err) { movieError = err; log(`[fail] ${sourceId} movie flow -> ${err.code || ''} ${err.message}`); }
      } else {
        movieError = new Error('no movie item in search results');
        log(`[warn] ${sourceId} movie flow -> no movie item`);
      }
    }

    const seriesFound = await findItem(core, sourceId, plan.seriesQueries, (items) => pickSeries(items, plan.wantAnime));
    if (seriesFound) {
      try { await runSeriesFlow(core, sourceId, seriesFound, result); result.series.query = seriesFound.query; }
      catch (err) { seriesError = err; log(`[fail] ${sourceId} series flow -> ${err.code || ''} ${err.message}`); }
    } else {
      seriesError = new Error('no series item in search results');
      log(`[warn] ${sourceId} series flow -> no series item`);
    }

    if (seriesError) result.error = seriesError.message;
    else if (movieError) result.error = movieError.message;
    const movieOk = result.movie && result.movie.probedStreams > 0;
    const seriesOk = result.series && result.series.probedStreams > 0;
    result.status = (seriesOk && (movieOk || plan.movieQueries.length === 0)) ? 'ok' : 'fail';
    if (result.status === 'fail') {
      report.ok = false;
      if (seriesError) throw seriesError;
      if (movieError) throw movieError;
      throw new Error('no reachable stream');
    }
    log(`[ok] ${sourceId} -> ${result.status}`);
  } catch (err) {
    result.status = 'fail';
    result.error = `${err.code ? err.code + ': ' : ''}${err.message}`;
    result.errorCode = err.code || 'ERROR';
    report.ok = false;
    log(`[fail] ${sourceId} -> ${result.error}`);
  }
  report.sources[sourceId] = result;
}

const { core } = createCore({
  env: { ...env, SC_HTTP_TIMEOUT_MS: env.SC_HTTP_TIMEOUT_MS || '25000' },
});
const sourceIds = core.listSources().filter((id) => (only.size ? only.has(id) : true) && !skip.has(id));
for (const id of sourceIds) await runSource(core, id);

report.finishedAt = new Date().toISOString();
report.skipped = [...skip];
const failed = Object.entries(report.sources).filter(([, s]) => s.status !== 'ok').map(([id]) => id);
log(`\n== summary ==`);
for (const [id, s] of Object.entries(report.sources)) {
  log(`${s.status === 'ok' ? 'PASS' : 'FAIL'} ${id}${s.error ? ' — ' + s.error : ''}`);
}
log(`skipped: ${[...skip].join(', ') || 'none'}`);

if (env.SMOKE_REPORT) {
  try {
    mkdirSync(dirname(env.SMOKE_REPORT), { recursive: true });
    writeFileSync(env.SMOKE_REPORT, JSON.stringify(report, null, 2) + '\n');
  } catch (e) {
    log(`could not write report: ${e.message}`);
  }
}
if (failed.length > 0 && requireAll) process.exitCode = 1;
