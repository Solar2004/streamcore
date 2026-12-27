import { BaseAdapter } from './base.js';
import { CoreError, ErrorCode } from '../core/errors.js';
import { buildId, parseId, makeMediaItem, makeEpisode, makeStreamSource, encodeRef } from '../core/models.js';

const API = '/wp-api/v1';
const NATIVE = new Set(['movies', 'tvshows', 'animes']);
const KIND_TO_NATIVE = { movie: 'movies', series: 'tvshows', anime: 'animes' };

function externalKind(nativeType) {
  return nativeType === 'movies' ? 'movie' : 'series';
}

function yearOf(item) {
  if (item.release_date) {
    const y = parseInt(String(item.release_date).slice(0, 4), 10);
    if (y > 1880) return y;
  }
  const m = /\((19|20)\d{2}\)/.exec(item.title || '');
  return m ? parseInt(m[0].slice(1, 5), 10) : null;
}

/** Cuevana 3 — WordPress React SPA backed by /wp-api/v1. */
export class Cuevana3Adapter extends BaseAdapter {
  api(path) {
    return this.url(`${API}${path}`);
  }

  async apiJson(path, opts = {}) {
    const { data } = await this.http.json(this.api(path), {
      referer: `${this.baseUrl}/`,
      headers: { Accept: 'application/json,text/plain,*/*' },
      ...opts,
    });
    if (!data || data.error !== false) {
      const msg = data && data.message ? String(data.message).slice(0, 80) : 'api error';
      throw new CoreError(ErrorCode.NOT_FOUND, msg, { sourceId: this.sourceId });
    }
    return data.data;
  }

  posterOf(item) {
    if (item.images && item.images.poster) return `${this.baseUrl}/wp-content/uploads${item.images.poster}`;
    if (item.images && item.images.backdrop) return `${this.baseUrl}/wp-content/uploads${item.images.backdrop}`;
    if (item.poster && /^https?:\/\//i.test(item.poster)) return item.poster;
    if (item.poster) return `https://image.tmdb.org/t/p/w500${item.poster}`;
    return null;
  }

  toMedia(item, forcedNative = null) {
    const nativeType = NATIVE.has(forcedNative) ? forcedNative : (NATIVE.has(item.type) ? item.type : 'movies');
    const slug = item.slug || (item._id ? String(item._id) : '');
    if (!slug) return null;
    let title = (item.title || '').trim();
    if (!title) return null;
    return makeMediaItem({
      id: buildId(this.sourceId, nativeType, slug),
      sourceId: this.sourceId,
      kind: externalKind(nativeType),
      key: slug,
      nativeType,
      title,
      year: yearOf(item),
      poster: this.posterOf(item),
      synopsis: item.overview || '',
      isAnime: nativeType === 'animes',
    });
  }

  async search(query) {
    let data;
    try {
      data = await this.apiJson(
        `/search?q=${encodeURIComponent(query)}&page=1&postType=any&postsPerPage=24`
      );
    } catch (err) { if (err.code === ErrorCode.PARSE) return []; throw err; }
    const posts = Array.isArray(data && data.posts) ? data.posts : [];
    return posts.map((p) => this.toMedia(p)).filter(Boolean).slice(0, 40);
  }

  async getMainPage({ kind = 'movie', page = 1 } = {}) {
    const nativeType = KIND_TO_NATIVE[kind] || (kind === 'tvshows' ? 'tvshows' : 'movies');
    const safePage = Math.max(1, parseInt(page, 10) || 1);
    let data;
    try {
      data = await this.apiJson(
        `/listing/${nativeType}?page=${safePage}&orderBy=modified&order=desc&postType=${nativeType}&postsPerPage=24`
      );
    } catch (err) { if (err.code === ErrorCode.PARSE) return []; throw err; }
    const posts = Array.isArray(data && data.posts) ? data.posts : [];
    return posts.map((p) => this.toMedia(p, nativeType)).filter(Boolean);
  }

  async getDetails(id) {
    const { kind: nativeType, key: slug } = parseId(id);
    if (!NATIVE.has(nativeType)) {
      // Legacy/unscoped ids: try movies then tvshows then animes.
      for (const t of ['movies', 'tvshows', 'animes']) {
        try {
          const found = await this.getDetails(buildId(this.sourceId, t, slug));
          if (found) return found;
        } catch (err) { if (err.code !== ErrorCode.NOT_FOUND) throw err; }
      }
      return null;
    }
    let data;
    try { data = await this.apiJson(`/single/${nativeType}?slug=${encodeURIComponent(slug)}&postType=${nativeType}`); }
    catch (err) { if (err.code === ErrorCode.PARSE) return null; throw err; }
    if (!data || !data._id) return null;
    const media = this.toMedia(data, nativeType);
    if (!media) return null;
    media.nativeId = data._id;
    return media;
  }

  async getEpisodes(id) {
    const { kind: nativeType, key: slug } = parseId(id);
    const type = NATIVE.has(nativeType) ? nativeType : 'tvshows';
    const detail = await this.apiJson(`/single/${type}?slug=${encodeURIComponent(slug)}&postType=${type}`);
    if (!detail || !detail._id) return [];
    const postId = detail._id;
    let first;
    try { first = await this.apiJson(`/single/episodes/list?_id=${postId}&season=1&page=1&postsPerPage=100`); }
    catch (err) { if (err.code === ErrorCode.PARSE) return []; throw err; }
    let seasons = Array.isArray(first.seasons) ? first.seasons.map((s) => parseInt(s, 10)).filter(Number.isFinite) : [];
    if (seasons.length === 0) seasons = [1];
    seasons = [...new Set(seasons)].sort((a, b) => a - b);

    const episodes = [];
    for (const season of seasons) {
      let page = 1;
      for (;;) {
        let data;
        if (page === 1 && season === 1) data = first;
        else {
          try { data = await this.apiJson(`/single/episodes/list?_id=${postId}&season=${season}&page=${page}&postsPerPage=100`); }
          catch (err) { if (err.code === ErrorCode.PARSE) break; throw err; }
        }
        const posts = Array.isArray(data && data.posts) ? data.posts : [];
        for (const p of posts) {
          const epSeason = Number.isFinite(parseInt(p.season_number, 10)) ? parseInt(p.season_number, 10) : season;
          const epNum = Number.isFinite(parseInt(p.episode_number, 10)) ? parseInt(p.episode_number, 10) : null;
          if (!p.slug || !p._id) continue;
          episodes.push(makeEpisode({
            id: buildId(this.sourceId, 'episode', `${p._id}:${p.slug}`),
            seriesId: id,
            sourceId: this.sourceId,
            season: epSeason,
            episode: epNum ?? 0,
            title: p.title || `Episodio ${epNum ?? ''}`.trim(),
            overview: p.overview || '',
            poster: p.still_path ? `https://image.tmdb.org/t/p/w300${p.still_path}` : null,
            key: `${p._id}:${p.slug}`,
            nativeType: 'episode',
          }));
        }
        const pg = data.pagination || {};
        if (!pg || !(pg.current_page < pg.last_page) || posts.length === 0) break;
        page += 1;
        if (page > 20) break;
      }
    }
    episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
    return episodes;
  }

  async getStreamSources(id) {
    const { kind, key } = parseId(id);
    let postId = null;
    if (kind === 'episode') {
      postId = parseInt(String(key).split(':')[0], 10);
    } else {
      const detail = await this.getDetails(id);
      postId = detail && detail.nativeId ? detail.nativeId : parseInt(String(key), 10);
    }
    if (!postId) throw new CoreError(ErrorCode.NOT_FOUND, 'player id not found', { sourceId: this.sourceId });
    let data;
    try { data = await this.apiJson(`/player?postId=${postId}`); }
    catch (err) { if (err.code === ErrorCode.PARSE) return []; throw err; }
    const embeds = Array.isArray(data && data.embeds) ? data.embeds : [];
    return embeds.map((e) => {
      const label = [e.language, e.quality, e.server].filter(Boolean).join(' · ') || 'Online';
      const ref = encodeRef({ v: 1, t: 'cv-player', url: e.url, label, quality: e.quality || '', sid: this.sourceId });
      return makeStreamSource({
        ref,
        url: e.url,
        quality: e.quality || '',
        label,
        headers: {},
        referer: `${this.baseUrl}/`,
        sourceId: this.sourceId,
        kind: 'embed',
      });
    });
  }

  async resolveStream(ref) {
    const data = this.readRef(ref);
    if (data.t !== 'cv-player' || !data.url) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'unknown cuevana ref', { sourceId: this.sourceId });
    }
    const page = await this.http.text(data.url, {
      referer: `${this.baseUrl}/`,
      headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      timeoutMs: 20000,
    });
    const streams = await this.resolveEmbedUrl(data.url, {
      referer: `${this.baseUrl}/`,
      quality: data.quality || '',
      label: data.label || 'Cuevana',
      pageHtml: page,
    });
    if (streams.length === 0) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'no playable stream from cuevana player', { sourceId: this.sourceId });
    }
    return streams;
  }
}
