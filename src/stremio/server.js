import http from 'node:http';
import { buildManifest, buildCatalogs, catalogMatchesKind } from './manifest.js';
import { CoreError, ErrorCode, asCoreError, errorResponse } from '../core/errors.js';
import { parseId } from '../core/models.js';

const EMPTY = Object.freeze({});

function sendJson(res, status, body, cache = 'no-store') {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Cache-Control': cache,
  });
  res.end(payload);
}

function httpStatusFor(err) {
  switch (err.code) {
    case ErrorCode.BAD_REQUEST:
    case ErrorCode.UNSUPPORTED: return 400;
    case ErrorCode.NOT_FOUND: return 404;
    case ErrorCode.UPSTREAM_TIMEOUT: return 504;
    case ErrorCode.SOURCE_UNAVAILABLE:
    case ErrorCode.CLOUDFLARE_CHALLENGE:
    case ErrorCode.UPSTREAM_HTTP:
    case ErrorCode.RESOLVE_FAILED: return 502;
    default: return 500;
  }
}

function stremioMeta(item) {
  const meta = {
    id: item.id,
    type: item.type,
    name: item.title,
    ...(item.poster ? { poster: item.poster } : {}),
    ...(item.year ? { releaseInfo: String(item.year) } : {}),
    ...(item.synopsis ? { description: item.synopsis } : {}),
  };
  return meta;
}

function stremioStream(stream, sourceId, sourceLabel) {
  const headers = { ...(stream.headers || EMPTY) };
  if (stream.referer && !headers.Referer) headers.Referer = stream.referer;
  const qualityText = stream.quality || 'auto';
  const labelText = stream.label || stream.container || 'stream';
  const title = `${qualityText} · ${labelText}`;
  return {
    url: stream.url,
    name: `${sourceLabel || 'StreamCore'} · ${sourceId}`,
    title,
    description: `${sourceLabel || sourceId} — ${labelText}`,
    behaviorHints: {
      ...(Object.keys(headers).length ? { proxyHeaders: { request: headers } } : {}),
      ...(stream.container === 'hls' ? { notWebReady: false } : {}),
    },
  };
}

/**
 * @param {{core: import('../core/service.js').StreamCore, config: Record<string, any>, env?: NodeJS.ProcessEnv}} opts
 */
export function createAddonServer({ core, config, env = process.env }) {
  const manifest = buildManifest(config, core.listSources());
  const catalogs = buildCatalogs(config).filter((c) => core.adapters.has(c.sourceId));
  const sourceLabel = (id) => (config[id] && config[id].label) || id;

  async function handleCatalog(type, catalogId, extras) {
    const cat = catalogs.find((c) => c.id === catalogId);
    if (!cat || cat.type !== type) return { metas: [] };
    const search = String(extras.search || '').trim();
    const skip = Math.max(0, parseInt(extras.skip || '0', 10) || 0);
    let items = [];
    try {
      if (search) {
        const found = await core.search(cat.sourceId, search);
        items = found.filter((it) => catalogMatchesKind(it, cat.kind));
      } else {
        const page = Math.floor(skip / 24) + 1;
        items = await core.getMainPage(cat.sourceId, cat.kind, page);
        items = items.filter((it) => catalogMatchesKind(it, cat.kind));
      }
    } catch {
      return { metas: [] };
    }
    return { metas: items.map(stremioMeta) };
  }

  async function handleMeta(type, id) {
    const parsed = parseId(id);
    if (!parsed.sourceId || !core.adapters.has(parsed.sourceId)) return { meta: null };
    let item;
    try { item = await core.getDetails(parsed.sourceId, id); }
    catch { return { meta: null }; }
    const meta = stremioMeta(item);
    if (item.type === 'series') {
      try {
        const episodes = await core.getEpisodes(parsed.sourceId, id);
        meta.videos = episodes.map((ep) => ({
          id: ep.id,
          seriesId: id,
          season: ep.season,
          episode: ep.episode,
          number: ep.episode,
          title: ep.title || `Episodio ${ep.episode}`,
          ...(ep.overview ? { overview: ep.overview } : {}),
          ...(ep.poster ? { thumbnail: ep.poster } : {}),
        }));
      } catch { meta.videos = []; }
    }
    void type;
    return { meta };
  }

  async function handleStream(id) {
    const parsed = parseId(id);
    if (!parsed.sourceId || !core.adapters.has(parsed.sourceId)) return { streams: [] };
    try {
      // Stremio clients cannot retry a 403 HLS edge themselves; verify by default.
      // Set SC_PROBE_STREAMS=0 for faster, unverified stream lists.
      const probe = env.SC_PROBE_STREAMS !== '0';
      const { streams } = await core.getStreams(parsed.sourceId, id, { probe });
      return {
        streams: streams.map((s) => stremioStream(s, parsed.sourceId, sourceLabel(parsed.sourceId))),
      };
    } catch {
      return { streams: [] };
    }
  }

  async function readQueryBody(req, url) {
    const params = Object.fromEntries(url.searchParams.entries());
    return params;
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'GET, OPTIONS',
          'Access-Control-Allow-Headers': '*',
        });
        res.end();
        return;
      }
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: { code: ErrorCode.BAD_REQUEST, message: 'GET only' } });
        return;
      }
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = decodeURIComponent(url.pathname);

      if (pathname === '/manifest.json') {
        sendJson(res, 200, manifest, 'public, max-age=300');
        return;
      }
      if (pathname === '/health') {
        sendJson(res, 200, { ok: true, sources: core.listSources() });
        return;
      }
      if (pathname === '/api/ext/diag') {
        const target = String(url.searchParams.get('url') || '');
        if (!/^https?:\/\//i.test(target)) { sendJson(res, 400, { ok: false, error: 'bad url' }); return; }
        const mode = String(url.searchParams.get('mode') || 'fetch');
        if (mode === 'http2') {
          try {
            const h2 = await import('node:http2');
            const u = new URL(target);
            const client = h2.connect(u.origin);
            const out = await new Promise((resolve, reject) => {
              const req = client.request({
                ':method': 'GET',
                ':path': u.pathname + u.search,
                'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
                'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
                'accept-language': 'es-ES,es;q=0.9,en;q=0.8',
                'sec-ch-ua': '"Chromium";v="126", "Not.A/Brand";v="24"',
                'sec-ch-ua-mobile': '?0',
                'sec-ch-ua-platform': '"Windows"',
                'sec-fetch-dest': 'iframe',
                'sec-fetch-mode': 'navigate',
                'sec-fetch-site': 'cross-site',
                'upgrade-insecure-requests': '1',
                'referer': 'https://cinehax.com/',
              });
              let status = 0; const chunks = []; let total = 0;
              req.on('response', (h) => { status = h[':status']; });
              req.on('data', (c) => { total += c.length; if (chunks.length < 4) chunks.push(c); });
              req.on('end', () => { client.close(); resolve({ status, len: total, head: Buffer.concat(chunks).toString('utf8').slice(0, 160) }); });
              req.on('error', (e) => { client.close(); reject(e); });
              req.setTimeout(20000, () => { req.destroy(new Error('timeout')); });
              req.end();
            });
            sendJson(res, 200, { ok: true, mode, ...out });
          } catch (e) { sendJson(res, 200, { ok: false, mode, error: String(e && e.message || e) }); }
          return;
        }
        if (mode === 'curl') {
          try {
            const { execFile } = await import('node:child_process');
            const out = await new Promise((resolve) => {
              execFile('curl', ['-sS', '-L', '--http2', '--max-time', '20', '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36', '-H', 'accept-language: es-ES,es;q=0.9', '-o', '/dev/null', '-w', '%{http_code} %{size_download}', target], { timeout: 25000 }, (err, stdout, stderr) => resolve({ err: err ? String(err.message) : null, stdout: String(stdout).trim(), stderr: String(stderr).slice(0, 120) }));
            });
            sendJson(res, 200, { ok: true, mode, ...out });
          } catch (e) { sendJson(res, 200, { ok: false, mode, error: String(e && e.message || e) }); }
          return;
        }
        const http = core.adapters.values().next().value.http;
        try {
          const r = await http.request(target, { timeoutMs: 20000, retries: 0 });
          sendJson(res, 200, { ok: true, status: r.status, final: r.url, server: r.headers.get('server'), cfray: r.headers.get('cf-ray'), ct: r.headers.get('content-type'), len: r.text.length, head: r.text.slice(0, 200) });
        } catch (e) {
          sendJson(res, 200, { ok: false, code: e.code, message: e.message, status: e.details?.status, detail: e.details?.detail });
        }
        return;
      }
      // ---------- Stremio protocol ----------
      const catalogM = /^\/catalog\/(movie|series)\/([^/]+?)(?:\/(.+?))?\.json$/.exec(url.pathname);
      if (catalogM) {
        const type = catalogM[1];
        const catalogId = decodeURIComponent(catalogM[2]);
        const extras = {};
        if (catalogM[3]) {
          const segment = decodeURIComponent(catalogM[3]);
          const extraParams = new URLSearchParams(segment.replace(/&/g, '&'));
          for (const [k, v] of extraParams) extras[k] = v;
        }
        for (const [k, v] of url.searchParams) extras[k] = v;
        const body = await handleCatalog(type, catalogId, extras);
        sendJson(res, 200, body, 'public, max-age=60');
        return;
      }

      const metaM = /^\/meta\/(movie|series)\/(.+)\.json$/.exec(url.pathname);
      if (metaM) {
        const id = decodeURIComponent(metaM[2]);
        sendJson(res, 200, await handleMeta(metaM[1], id), 'public, max-age=300');
        return;
      }

      const streamM = /^\/stream\/(movie|series)\/(.+)\.json$/.exec(url.pathname);
      if (streamM) {
        const id = decodeURIComponent(streamM[2]);
        sendJson(res, 200, await handleStream(id));
        return;
      }

      // ---------- CloudStream bridge API ----------
      if (pathname.startsWith('/api/ext/')) {
        const q = await readQueryBody(req, url);
        const source = String(q.source || '').trim();
        const needSource = () => {
          if (!source || !core.adapters.has(source)) {
            throw new CoreError(ErrorCode.BAD_REQUEST, 'valid source is required', { sourceId: source || undefined });
          }
        };
        try {
          let data;
          switch (pathname) {
            case '/api/ext/catalog': {
              needSource();
              const kind = String(q.kind || 'movie');
              if (!['movie', 'series', 'anime'].includes(kind)) {
                throw new CoreError(ErrorCode.BAD_REQUEST, 'kind must be movie, series or anime', { sourceId: source });
              }
              const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
              data = { items: await core.getMainPage(source, kind, page) };
              break;
            }
            case '/api/ext/search': {
              needSource();
              const query = String(q.q || '').trim();
              data = { items: await core.search(source, query) };
              break;
            }
            case '/api/ext/search-all': {
              data = { results: await core.searchAll(String(q.q || '').trim()) };
              break;
            }
            case '/api/ext/detail': {
              needSource();
              data = { item: await core.getDetails(source, String(q.id || '')) };
              break;
            }
            case '/api/ext/episodes': {
              needSource();
              data = { episodes: await core.getEpisodes(source, String(q.id || '')) };
              break;
            }
            case '/api/ext/sources': {
              needSource();
              data = { sources: await core.getStreamSources(source, String(q.id || '')) };
              break;
            }
            case '/api/ext/streams': {
              needSource();
              const probe = q.probe === '1' || env.SC_PROBE_STREAMS === '1';
              data = await core.getStreams(source, String(q.id || ''), { probe });
              break;
            }
            case '/api/ext/resolve': {
              needSource();
              data = { streams: await core.resolveStream(source, String(q.ref || '')) };
              break;
            }
            default:
              throw new CoreError(ErrorCode.NOT_FOUND, 'unknown api endpoint');
          }
          sendJson(res, 200, { ok: true, data });
        } catch (err) {
          const ce = asCoreError(err);
          sendJson(res, httpStatusFor(ce), errorResponse(ce));
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: { code: ErrorCode.NOT_FOUND, message: 'not found' } });
    } catch (err) {
      const ce = asCoreError(err);
      try {
        sendJson(res, httpStatusFor(ce), { ok: false, error: ce.toJSON() });
      } catch {
        try { res.destroy(); } catch { /* ignore */ }
      }
    }
  });
  return server;
}
