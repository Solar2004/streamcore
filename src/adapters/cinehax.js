import { BaseAdapter } from './base.js';
import { CoreError, ErrorCode } from '../core/errors.js';
import {
  attr, textOf, metaContent, titleTag, absoluteUrl, openingTags, uniqueBy, toInt,
} from '../core/html.js';
import { buildId, parseId, makeMediaItem, makeEpisode, makeStreamSource } from '../core/models.js';

const TMDB_IMG = 'https://image.tmdb.org/t/p/w342';

function titleOfRow(row) {
  return row.title || row.name || row.original_title || row.original_name || '';
}

function yearOfRow(row) {
  const date = row.release_date || row.first_air_date || '';
  const y = parseInt(String(date).slice(0, 4), 10);
  return y > 1880 ? y : null;
}

function cleanDetailTitle(raw) {
  return String(raw || '')
    .replace(/^Ver\s+/i, '')
    .replace(/\s*\|\s*CINE HAX.*$/i, '')
    .replace(/\s+Online\b[\s\S]*$/i, '')
    .replace(/\s+Serie\s+Completa\b/i, '')
    .replace(/\s+\(\d{4}\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function yearFromTitle(raw) {
  const m = /\((\d{4})\)/.exec(raw || '');
  return m ? parseInt(m[1], 10) : null;
}

/** CineHax — server-rendered HTML + TMDB live-search ajax + UnLimPlay embeds. */
export class CinehaxAdapter extends BaseAdapter {
  toMedia(row) {
    const tmdbId = row.id;
    if (!tmdbId) return null;
    const isTv = row.media_type === 'tv' || row.first_air_date;
    const kind = isTv ? 'series' : 'movie';
    const title = titleOfRow(row);
    if (!title) return null;
    let poster = null;
    if (row.poster_path) poster = `${TMDB_IMG}${row.poster_path}`;
    else if (row.poster && /^https?:\/\//i.test(row.poster)) poster = row.poster;
    return makeMediaItem({
      id: buildId(this.sourceId, kind, String(tmdbId)),
      sourceId: this.sourceId,
      kind,
      key: String(tmdbId),
      nativeType: kind,
      title,
      year: yearOfRow(row),
      poster,
      synopsis: row.overview || '',
    });
  }

  async search(query) {
    const res = await this.http.request(
      this.url(`/ajax?action=tmdb_live_search&query=${encodeURIComponent(query)}`),
      { referer: `${this.baseUrl}/`, headers: { Accept: 'application/json,text/plain,*/*', 'X-Requested-With': 'XMLHttpRequest' } }
    );
    let parsed;
    try { parsed = JSON.parse(res.text); } catch { return []; }
    if (!parsed || parsed.success === false || !Array.isArray(parsed.data)) return [];
    return parsed.data
      .filter((row) => row.media_type === 'movie' || row.media_type === 'tv')
      .map((row) => this.toMedia(row))
      .filter(Boolean)
      .slice(0, 40);
  }

  parseCards(html, wantedKind) {
    const out = [];
    const all = String(html || '').match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
    for (const block of all) {
      const open = block.slice(0, block.indexOf('>') + 1);
      const cls = attr(open, 'class') || '';
      if (!/\bcx-card\b/.test(cls)) continue;
      const href = attr(open, 'href') || '';
      const m = /\/(pelicula|serie)\/(\d+)(?:-[^/?#]*)?\/?/.exec(href);
      if (!m) continue;
      const kind = m[1] === 'pelicula' ? 'movie' : 'series';
      if (wantedKind && kind !== wantedKind) continue;
      const tmdbId = m[2];
      const imgTag = (block.match(/<img\b[^>]*>/i) || [''])[0];
      let title = attr(open, 'title') || attr(imgTag, 'alt') || '';
      title = title.replace(/^Ver\s+/i, '').trim();
      if (!title) continue;
      const poster = absoluteUrl(this.baseUrl, attr(imgTag, 'src') || attr(imgTag, 'data-src') || '');
      const av = /\bdata-cp-av\s*=\s*["'](?:movie|tv)\/\d+["']/i.test(block);
      const dateMatch = /data-cp-rd\s*=\s*["'](\d{4})/.exec(block);
      out.push(makeMediaItem({
        id: buildId(this.sourceId, kind, tmdbId),
        sourceId: this.sourceId,
        kind,
        key: tmdbId,
        nativeType: kind,
        title,
        year: dateMatch ? parseInt(dateMatch[1], 10) : null,
        poster: poster || null,
        synopsis: '',
        ...(av ? {} : {}),
      }));
    }
    return uniqueBy(out, (x) => x.id);
  }

  async getMainPage({ kind = 'movie', page = 1 } = {}) {
    const type = kind === 'series' || kind === 'tvshows' ? 'series' : 'movie';
    const n = Math.max(1, parseInt(page, 10) || 1);
    if (n > 1) return [];
    const path = type === 'movie' ? '/peliculas/' : '/series/';
    const html = await this.http.text(this.url(path), { referer: `${this.baseUrl}/` });
    return this.parseCards(html, type);
  }

  async getDetails(id) {
    const { kind, key } = parseId(id);
    const type = kind === 'series' || kind === 'tvshows' ? 'series' : 'movie';
    const path = type === 'movie' ? `/pelicula/${key}/` : `/serie/${key}/`;
    const res = await this.http.request(this.url(path), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return null;
    const html = res.text;
    const rawTitle = titleTag(html);
    let title = cleanDetailTitle(rawTitle);
    if (!title) {
      const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
      title = h1 ? cleanDetailTitle(textOf(h1[1])) : '';
    }
    if (!title) return null;
    const poster = metaContent(html, 'og:image') || metaContent(html, 'twitter:image') || '';
    const synopsis = metaContent(html, 'description') || metaContent(html, 'og:description') || '';
    const year = yearFromTitle(rawTitle) || null;

    const media = makeMediaItem({
      id: buildId(this.sourceId, type, key),
      sourceId: this.sourceId,
      kind: type,
      key,
      nativeType: type,
      title,
      year,
      poster: poster || null,
      synopsis,
    });
    if (type === 'series') {
      const seasons = new Set();
      for (const m of html.matchAll(/\/temporada-(\d+)\/episodio-\d+\//gi)) seasons.add(parseInt(m[1], 10));
      if (seasons.size) media.seasons = [...seasons].sort((a, b) => a - b);
    }
    return media;
  }

  parseEpisodeLinks(html, seriesId, seasonHint = null) {
    const out = [];
    const re = /<a\b[^>]*href\s*=\s*["']([^"']*\/temporada-(\d+)\/episodio-(\d+)\/?)[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
      const season = parseInt(m[2], 10);
      const epNum = parseInt(m[3], 10);
      if (seasonHint !== null && season !== seasonHint) continue;
      if (!Number.isFinite(season) || !Number.isFinite(epNum)) continue;
      const rawText = textOf(m[4]);
      let title = rawText
        .replace(/^(?:T\d+\s*·?\s*)?(?:E\d+\s*)?/i, '')
        .replace(/\s+\d+\s*min.*$/i, '')
        .split('·')[0]
        .replace(/\s+/g, ' ')
        .trim();
      if (!title || /^(?:Siguiente|T\d+|E\d+|Temporada\s*\d+)$/i.test(title)) {
        title = `Temporada ${season} Episodio ${epNum}`;
      }
      out.push(makeEpisode({
        id: buildId(this.sourceId, 'episode', `${seriesId}:${season}:${epNum}`),
        seriesId,
        sourceId: this.sourceId,
        season,
        episode: epNum,
        title: title || `Temporada ${season} Episodio ${epNum}`,
        overview: '',
        poster: null,
        key: `${seriesId}:${season}:${epNum}`,
        nativeType: 'episode',
      }));
    }
    return out;
  }

  async getEpisodes(id) {
    const { kind, key } = parseId(id);
    if (kind !== 'series' && kind !== 'tvshows') return [];
    const seriesId = key;
    const res = await this.http.request(this.url(`/serie/${seriesId}/`), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return [];
    const html = res.text;
    const fromDetail = this.parseEpisodeLinks(html, seriesId);
    const seasonNumbers = [...new Set(fromDetail.map((e) => e.season))].sort((a, b) => a - b);
    const all = [...fromDetail];
    for (const season of seasonNumbers) {
      try {
        const sr = await this.http.request(this.url(`/serie/${seriesId}/temporada-${season}/`), {
          referer: `${this.baseUrl}/`, allowStatus: [404],
        });
        if (sr.status === 200) all.push(...this.parseEpisodeLinks(sr.text, seriesId, season));
      } catch { /* fall back to detail-page links for this season */ }
    }
    return uniqueBy(all, (e) => `${e.season}:${e.episode}`).sort((a, b) => a.season - b.season || a.episode - b.episode);
  }

  async getStreamSources(id) {
    const { kind, key } = parseId(id);
    let path;
    if (kind === 'episode') {
      const [seriesId, season, ep] = String(key).split(':');
      path = `/serie/${seriesId}/temporada-${season}/episodio-${ep}/`;
    } else {
      path = `/pelicula/${key}/`;
    }
    const res = await this.http.request(this.url(path), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return [];
    const html = res.text;
    const urls = [];
    for (const tag of openingTags(html, 'iframe')) {
      const src = attr(tag, 'data-src') || attr(tag, 'src') || '';
      if (src) urls.push({ url: absoluteUrl(this.baseUrl, src), title: attr(tag, 'title') || '' });
    }
    for (const m of html.matchAll(/https?:\/\/unlimplay\.com\/f\/embed\/[^"'\s<>\\]+/gi)) {
      urls.push({ url: m[0].replace(/&amp;/g, '&'), title: '' });
    }
    for (const tag of openingTags(html, 'div') || []) {
      const u = attr(tag, 'data-url');
      if (u && /^https?:\/\//i.test(u)) urls.push({ url: u, title: attr(tag, 'data-title') || '' });
    }
    const uniq = uniqueBy(
      urls.filter((u) => u.url
        && !/^https?:\/\/(?:www\.)?cinehax\.com\//i.test(u.url)
        // Trailers on YouTube are not playable streams; resolving them only burns the budget.
        && !/^https?:\/\/(?:www\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(u.url)),
      (u) => u.url
    );
    return uniq.map((u) => {
      const label = u.title ? `UnLimPlay · ${u.title.replace(/^Reproductor:\s*/i, '')}` : 'UnLimPlay · Online';
      return makeStreamSource({
        ref: this.encodeRef({ v: 1, t: 'embed', url: u.url, label, quality: '' }),
        url: u.url,
        quality: '',
        headers: {},
        label,
        referer: `${this.baseUrl}/`,
        sourceId: this.sourceId,
        kind: 'embed',
      });
    });
  }

  async resolveStream(ref) {
    const data = this.readRef(ref);
    if (data.t !== 'embed' || !data.url) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'unknown cinehax ref', { sourceId: this.sourceId });
    }
    const streams = await this.resolveEmbedUrl(data.url, {
      referer: `${this.baseUrl}/`,
      quality: data.quality || '',
      label: data.label || 'CineHax',
    });
    if (streams.length === 0) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'no playable stream from embed', { sourceId: this.sourceId });
    }
    return streams;
  }
}
