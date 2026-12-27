import { BaseAdapter } from './base.js';
import { CoreError, ErrorCode } from '../core/errors.js';
import {
  attr, textOf, metaContent, titleTag, absoluteUrl, openingTags, uniqueBy, toInt,
} from '../core/html.js';
import { buildId, parseId, makeMediaItem, makeEpisode, makeStreamSource } from '../core/models.js';

function slugFromUrl(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts[parts.length - 1] || '';
  } catch { return ''; }
}

function cleanTitle(raw) {
  return String(raw || '')
    .replace(/^Ver\s+/i, '')
    .replace(/\s+Online\b[\s\S]*$/i, '')
    .replace(/\s+[–|-]\s+Anime\s*Online.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * AnimeOnline Ninja — WordPress anime catalog. Domain rotation is a config
 * change only. Listed as unreachable in the README when its DNS is gone.
 */
export class AnimeonlineAdapter extends BaseAdapter {
  async wpSearch(query) {
    const res = await this.http.request(
      this.url(`/wp-json/wp/v2/search?search=${encodeURIComponent(query)}&per_page=24`),
      { referer: `${this.baseUrl}/`, headers: { Accept: 'application/json' }, allowStatus: [400, 404] }
    );
    if (res.status !== 200) return null;
    try {
      const rows = JSON.parse(res.text);
      return Array.isArray(rows) ? rows : null;
    } catch { return null; }
  }

  rowToMedia(row) {
    const url = row.url || '';
    if (!url) return null;
    const slug = slugFromUrl(url);
    if (!slug) return null;
    const title = cleanTitle(textOf(row.title || ''));
    if (!title) return null;
    const subtype = String(row.subtype || 'anime').toLowerCase();
    const kind = /movie|pelicula/.test(subtype) ? 'movie' : 'series';
    return makeMediaItem({
      id: buildId(this.sourceId, kind, slug),
      sourceId: this.sourceId,
      kind,
      key: slug,
      nativeType: kind,
      title,
      year: null,
      poster: null,
      synopsis: '',
      isAnime: true,
    });
  }

  parseHtmlCards(html) {
    const out = [];
    const blocks = String(html || '').match(/<article\b[^>]*>[\s\S]*?<\/article>/gi) || [];
    for (const block of blocks) {
      const link = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(block);
      if (!link) continue;
      const href = absoluteUrl(this.baseUrl, link[1]);
      const pm = /\/(anime|animes|serie|series|ver|pelicula)\/([^/?#]+)/i.exec(link[1]);
      if (!pm) continue;
      const slug = pm[2];
      const img = (block.match(/<img\b[^>]*>/i) || [''])[0];
      const titleMatch = /<h[23]\b[^>]*>([\s\S]*?)<\/h[23]>/i.exec(block);
      const title = titleMatch ? textOf(titleMatch[1]) : attr(img, 'alt') || '';
      if (!title || !slug) continue;
      const kind = /pelicula/i.test(pm[1]) ? 'movie' : 'series';
      out.push(makeMediaItem({
        id: buildId(this.sourceId, kind, slug),
        sourceId: this.sourceId,
        kind,
        key: slug,
        nativeType: kind,
        title: cleanTitle(title),
        year: null,
        poster: absoluteUrl(this.baseUrl, attr(img, 'data-src') || attr(img, 'src') || '') || null,
        synopsis: '',
        isAnime: true,
      }));
    }
    return uniqueBy(out, (x) => x.id);
  }

  async search(query) {
    const rows = await this.wpSearch(query);
    if (rows) return rows.map((r) => this.rowToMedia(r)).filter(Boolean);
    const html = await this.http.text(this.url(`/?s=${encodeURIComponent(query)}`), { referer: `${this.baseUrl}/` });
    return this.parseHtmlCards(html);
  }

  async getMainPage({ kind = 'series', page = 1 } = {}) {
    const n = Math.max(1, parseInt(page, 10) || 1);
    const html = await this.http.text(this.url(n === 1 ? '/' : `/page/${n}/`), { referer: `${this.baseUrl}/` });
    return this.parseHtmlCards(html);
  }

  async getDetails(id) {
    const { kind, key: slug } = parseId(id);
    const type = kind === 'movie' ? 'movie' : 'series';
    // Try common permalink roots until one answers with content.
    const roots = type === 'movie' ? ['pelicula', 'anime', 'ver'] : ['anime', 'serie', 'series'];
    let html = '';
    let finalUrl = '';
    for (const root of roots) {
      const res = await this.http.request(this.url(`/${root}/${slug}/`), {
        referer: `${this.baseUrl}/`, allowStatus: [404],
      });
      if (res.status === 200 && /<title/i.test(res.text)) { html = res.text; finalUrl = res.url; break; }
    }
    if (!html) return null;
    const rawTitle = titleTag(html);
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    const title = cleanTitle(h1 ? textOf(h1[1]) : rawTitle);
    if (!title) return null;
    const poster = metaContent(html, 'og:image') || metaContent(html, 'twitter:image') || '';
    const synopsis = metaContent(html, 'og:description') || metaContent(html, 'description') || '';
    const year = (() => { const m = /\((\d{4})\)/.exec(rawTitle); return m ? parseInt(m[1], 10) : null; })();
    return makeMediaItem({
      id: buildId(this.sourceId, type, slug),
      sourceId: this.sourceId,
      kind: type,
      key: slug,
      nativeType: type,
      title,
      year,
      poster: poster || null,
      synopsis,
      isAnime: true,
    });
  }

  episodeAnchors(html, seriesId) {
    const out = [];
    const re = /<a\b[^>]*href\s*=\s*["']([^"']*\/(?:episodio|capitulo|episode)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
      const href = absoluteUrl(this.baseUrl, m[1]);
      const key = slugFromUrl(href) || m[1];
      const text = textOf(m[2]);
      const seasonM = /temporada[\s-]*(\d+)|(\d+)x\d+/i.exec(text) || /temporada[\s-]*(\d+)/i.exec(key);
      const epM = /(\d+)x(\d+)/i.exec(text) || /(\d+)x(\d+)/i.exec(key) || /(?:episodio|capitulo|episode)[\s-]*(\d+)/i.exec(key);
      const season = seasonM ? parseInt(seasonM[1] || seasonM[2], 10) : 1;
      const ep = epM ? parseInt(epM[2] || epM[1], 10) : 0;
      out.push(makeEpisode({
        id: buildId(this.sourceId, 'episode', key),
        seriesId,
        sourceId: this.sourceId,
        season: Number.isFinite(season) ? season : 1,
        episode: Number.isFinite(ep) ? ep : 0,
        title: text || `Episodio ${ep}`,
        overview: '',
        poster: null,
        key,
        nativeType: 'episode',
      }));
    }
    return out;
  }

  async getEpisodes(id) {
    const { kind, key: slug } = parseId(id);
    if (kind === 'movie') return [];
    let html = '';
    for (const root of ['anime', 'serie', 'series']) {
      const res = await this.http.request(this.url(`/${root}/${slug}/`), { referer: `${this.baseUrl}/`, allowStatus: [404] });
      if (res.status === 200 && /<title/i.test(res.text)) { html = res.text; break; }
    }
    return uniqueBy(this.episodeAnchors(html, id), (e) => e.key).sort((a, b) => a.season - b.season || a.episode - b.episode);
  }

  async getStreamSources(id) {
    const { kind, key } = parseId(id);
    let html = '';
    if (kind === 'episode') {
      // Try the stored episode path first when it is a full relative path.
      const candidates = /^https?:\/\//i.test(key) || key.includes('/')
        ? [key, `/episodio/${key}/`, `/capitulo/${key}/`]
        : [`/episodio/${key}/`, `/capitulo/${key}/`];
      for (const c of candidates) {
        const res = await this.http.request(absoluteUrl(this.baseUrl, c), { referer: `${this.baseUrl}/`, allowStatus: [404] });
        if (res.status === 200) { html = res.text; break; }
      }
    } else {
      const detail = await this.getDetails(id);
      if (!detail) return [];
      const episodes = await this.getEpisodes(id);
      if (episodes.length === 0) return [];
      const first = episodes[0];
      const res = await this.http.request(absoluteUrl(this.baseUrl, first.key), { referer: `${this.baseUrl}/`, allowStatus: [404] });
      if (res.status === 200) html = res.text;
    }
    if (!html) return [];
    const candidates = [];
    for (const tag of openingTags(html, 'iframe')) {
      const src = attr(tag, 'data-src') || attr(tag, 'src');
      if (src) candidates.push(absoluteUrl(this.baseUrl, src));
    }
    for (const tag of openingTags(html, 'div')) {
      const raw = attr(tag, 'data-url');
      if (!raw) continue;
      let url = raw;
      if (!/^https?:\/\//i.test(raw)) {
        try {
          const dec = Buffer.from(raw, 'base64').toString('utf8').trim();
          if (/^https?:\/\//i.test(dec)) url = dec;
        } catch { /* not base64 */ }
      }
      if (/^https?:\/\//i.test(url)) candidates.push(url);
    }
    return uniqueBy(candidates, (u) => u).map((url) => makeStreamSource({
      ref: this.encodeRef({ v: 1, t: 'embed', url, label: 'AnimeOnline' }),
      url,
      quality: '',
      headers: {},
      label: 'AnimeOnline',
      referer: `${this.baseUrl}/`,
      sourceId: this.sourceId,
      kind: 'embed',
    }));
  }

  async resolveStream(ref) {
    const data = this.readRef(ref);
    if (data.t !== 'embed' || !data.url) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'unknown animeonline ref', { sourceId: this.sourceId });
    }
    const streams = await this.resolveEmbedUrl(data.url, {
      referer: `${this.baseUrl}/`, label: data.label || 'AnimeOnline',
    });
    if (streams.length === 0) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'no playable stream from embed', { sourceId: this.sourceId });
    }
    return streams;
  }
}
