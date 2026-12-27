import { BaseAdapter } from './base.js';
import { CoreError, ErrorCode } from '../core/errors.js';
import {
  attr, textOf, metaContent, titleTag, absoluteUrl, toInt, uniqueBy,
} from '../core/html.js';
import { buildId, parseId, makeMediaItem, makeEpisode, makeStreamSource } from '../core/models.js';

const LISTING = {
  movie: '/peliculas-online',
  series: '/series-online',
};

function decodeB64(value) {
  if (!value) return '';
  const raw = String(value).trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  try {
    const out = Buffer.from(raw, 'base64').toString('utf8').trim();
    return /^https?:\/\//i.test(out) ? out : '';
  } catch {
    return '';
  }
}

function parseYearFromTitle(title) {
  const m = /\((\d{4})\)/.exec(title || '');
  return m ? parseInt(m[1], 10) : null;
}

function cleanTitle(raw) {
  return String(raw || '')
    .replace(/^Ver\s+/i, '')
    .replace(/\s+Online\b[\s\S]*$/i, '')
    .replace(/\s*\|\s*PELISFLIX[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseCards(html, baseUrl) {
  const cards = [];
  const re = /<article\b[^>]*class\s*=\s*["'][^"']*\bTPost\b[^"']*["'][^>]*>[\s\S]*?<\/article>/gi;
  let m;
  while ((m = re.exec(html))) {
    const block = m[0];
    const link = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/i.exec(block);
    if (!link) continue;
    const href = absoluteUrl(baseUrl, link[1]);
    const pm = /\/(pelicula|serie|episodio)\/([^/?#]+)/.exec(link[1]);
    if (!pm) continue;
    const typePath = pm[1];
    const slug = pm[2];
    const kind = typePath === 'pelicula' ? 'movie' : typePath === 'serie' ? 'series' : 'episode';
    const imgTag = /<img\b[^>]*>/i.exec(block);
    const poster = imgTag ? (attr(imgTag[0], 'data-src') || attr(imgTag[0], 'src') || '') : '';
    const titleMatch = /<(?:h2|h3|div)\b[^>]*class\s*=\s*["'][^"']*\bTitle\b[^"']*["'][^>]*>([\s\S]*?)<\/(?:h2|h3|div)>/i.exec(block);
    const title = titleMatch ? textOf(titleMatch[1]) : (attr(imgTag ? imgTag[0] : '', 'alt') || '');
    const descMatch = /<div\b[^>]*class\s*=\s*["'][^"']*\bDescription\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
    const synopsis = descMatch ? textOf(descMatch[1]) : '';
    const dateMatch = /<span\b[^>]*class\s*=\s*["'][^"']*\bDate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block);
    const year = dateMatch ? (toInt(dateMatch[1]) || null) : parseYearFromTitle(title);
    cards.push({ href, kind, slug, title: title.trim(), poster: absoluteUrl(baseUrl, poster), synopsis, year });
  }
  return cards;
}

/** PelisFlix — server-rendered WordPress theme (TPost cards, base64 player buttons). */
export class Pelisflix1Adapter extends BaseAdapter {
  toMedia(card) {
    if (!card.title || !card.slug) return null;
    return makeMediaItem({
      id: buildId(this.sourceId, card.kind, card.slug),
      sourceId: this.sourceId,
      kind: card.kind,
      key: card.slug,
      nativeType: card.kind,
      title: card.title,
      year: card.year,
      poster: card.poster || null,
      synopsis: card.synopsis || '',
    });
  }

  async search(query) {
    const html = await this.http.text(this.url(`/?s=${encodeURIComponent(query)}`), {
      referer: `${this.baseUrl}/`,
    });
    return parseCards(html, this.baseUrl)
      .filter((c) => c.kind === 'movie' || c.kind === 'series')
      .map((c) => this.toMedia(c))
      .filter(Boolean)
      .slice(0, 40);
  }

  async getMainPage({ kind = 'movie', page = 1 } = {}) {
    const type = kind === 'series' || kind === 'tvshows' ? 'series' : 'movie';
    const base = LISTING[type];
    const n = Math.max(1, parseInt(page, 10) || 1);
    const path = n === 1 ? `${base}/` : `${base}/page/${n}/`;
    const html = await this.http.text(this.url(path), { referer: `${this.baseUrl}/` });
    return parseCards(html, this.baseUrl)
      .filter((c) => c.kind === type)
      .map((c) => this.toMedia(c))
      .filter(Boolean);
  }

  async getDetails(id) {
    const { kind, key: slug } = parseId(id);
    if (!slug) return null;
    const type = kind === 'series' || kind === 'tvshows' ? 'series' : 'movie';
    const path = type === 'movie' ? `/pelicula/${slug}/` : `/serie/${slug}/`;
    const res = await this.http.request(this.url(path), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return null;
    const html = res.text;

    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    let title = h1 ? textOf(h1[1]) : '';
    if (!title) title = cleanTitle(titleTag(html));
    title = cleanTitle(title);
    if (!title) return null;

    const desc = metaContent(html, 'description');
    const imageBlock = /<div\b[^>]*class\s*=\s*["'][^"']*\bImage\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i.exec(html);
    const imageTag = imageBlock ? (/<img\b[^>]*>/i.exec(imageBlock[0]) || [''])[0] : '';
    const topPost = /<article\b[^>]*class\s*=\s*["'][^"']*\bTPost\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i.exec(html);
    const topImgTag = topPost ? (/<img\b[^>]*>/i.exec(topPost[0]) || [''])[0] : '';
    const poster = metaContent(html, 'og:image')
      || (imageTag && (attr(imageTag, 'data-src') || attr(imageTag, 'src')))
      || (topImgTag && (attr(topImgTag, 'data-src') || attr(topImgTag, 'src')))
      || '';

    let year = null;
    const yr = /<span\b[^>]*class\s*=\s*["'][^"']*\bDate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);
    if (yr) {
      const y = toInt(yr[1]);
      if (y && y > 1880 && y < 2100) year = y;
    }
    if (!year) year = parseYearFromTitle(titleTag(html));

    const media = makeMediaItem({
      id: buildId(this.sourceId, type, slug),
      sourceId: this.sourceId,
      kind: type,
      key: slug,
      nativeType: type,
      title,
      year,
      poster: absoluteUrl(this.baseUrl, poster || '') || null,
      synopsis: desc || '',
    });
    if (type === 'series') {
      const seasons = this.seasonLinks(html);
      if (seasons.length) media.seasons = seasons.map((s) => s.season);
    }
    return media;
  }

  seasonLinks(html) {
    const out = new Map();
    const re = /<a\b[^>]*href\s*=\s*["']([^"']*\/temporada\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(html))) {
      const href = absoluteUrl(this.baseUrl, m[1]);
      const text = textOf(m[2]);
      const sm = /temporada\s*(\d+)/i.exec(text) || /-(\d+)\/?$/.exec(m[1]);
      const season = sm ? parseInt(sm[1], 10) : null;
      if (!href || !season) continue;
      if (!out.has(href)) out.set(href, { href, season });
    }
    return [...out.values()].sort((a, b) => a.season - b.season);
  }

  async getEpisodes(id) {
    const { key: slug } = parseId(id);
    const html = await this.http.text(this.url(`/serie/${slug}/`), { referer: `${this.baseUrl}/` });
    const seasons = this.seasonLinks(html);
    if (seasons.length === 0) return [];

    const episodeMap = new Map();
    // Bounded batches of 4 season pages.
    for (let i = 0; i < seasons.length; i += 4) {
      const batch = seasons.slice(i, i + 4);
      const pages = await Promise.all(batch.map(async (s) => {
        try {
          const res = await this.http.text(s.href, { referer: `${this.baseUrl}/` });
          return { season: s.season, html: res };
        } catch {
          return { season: s.season, html: '' };
        }
      }));
      for (const { season, html: seasonHtml } of pages) {
        const re = /<a\b[^>]*href\s*=\s*["']([^"']*\/episodio\/([^/"']+)\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
        let m;
        while ((m = re.exec(seasonHtml))) {
          const epSlug = m[2];
          if (!epSlug || episodeMap.has(epSlug)) continue;
          const text = textOf(m[3]);
          const epNum = (/(\d+)x(\d+)/.exec(epSlug) || [])[2]
            || (/(\d+)x(\d+)/.exec(text) || [])[2]
            || null;
          const ep = epNum ? parseInt(epNum, 10) : 0;
          const title = text || `Temporada ${season} Episodio ${ep}`;
          episodeMap.set(epSlug, makeEpisode({
            id: buildId(this.sourceId, 'episode', epSlug),
            seriesId: id,
            sourceId: this.sourceId,
            season,
            episode: ep,
            title,
            overview: '',
            poster: null,
            key: epSlug,
            nativeType: 'episode',
          }));
        }
      }
    }
    return [...episodeMap.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
  }

  async getStreamSources(id) {
    const { kind, key } = parseId(id);
    const slug = kind === 'episode' ? key : key;
    const path = kind === 'episode' ? `/episodio/${slug}/` : `/pelicula/${slug}/`;
    const html = await this.http.text(this.url(path), { referer: `${this.baseUrl}/` });
    const sources = [];
    const seen = new Set();
    // Labels live inside the same button div: `<div class="Button sgty" data-url="...">`.
    const re = /<div\b[^>]*data-url\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/div>/gi;
    let m;
    while ((m = re.exec(html))) {
      const decoded = decodeB64(m[1]);
      if (!decoded) continue;
      const label = textOf(m[2]).replace(/^\d+\s*/, '').replace(/\s+/g, ' ').trim();
      const quality = (/(\d{3,4}p)/i.exec(label) || [])[1] || (/HD/i.test(label) ? 'HD' : '');
      const dedupeKey = `${decoded}|${label}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      sources.push(makeStreamSource({
        ref: this.encodeRef({ v: 1, t: 'embed', url: decoded, label: label || 'PelisFlix', quality }),
        url: decoded,
        quality,
        headers: {},
        label: label || 'PelisFlix',
        referer: `${this.baseUrl}/`,
        sourceId: this.sourceId,
        kind: 'embed',
      }));
    }
    // Fallback: plain iframe/embed anchors if the theme changed.
    if (sources.length === 0) {
      const linkRe = /(?:href|data-url)\s*=\s*["'](https?:\/\/(?:nupload\.(?:my|me)|voe\.sx|streamwish\.to|vidhidepro\.com|filemoon\.[^/]+|hglink\.to)[^"']+)["']/gi;
      while ((m = linkRe.exec(html))) {
        const url = m[1];
        if (seen.has(url)) continue;
        seen.add(url);
        sources.push(makeStreamSource({
          ref: this.encodeRef({ v: 1, t: 'embed', url, label: 'PelisFlix' }),
          url,
          quality: '',
          label: 'PelisFlix',
          referer: `${this.baseUrl}/`,
          sourceId: this.sourceId,
          kind: 'embed',
        }));
      }
    }
    return uniqueBy(sources, (s) => s.ref);
  }

  async resolveStream(ref) {
    const data = this.readRef(ref);
    if (data.t !== 'embed' || !data.url) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'unknown pelisflix ref', { sourceId: this.sourceId });
    }
    const streams = await this.resolveEmbedUrl(data.url, {
      referer: `${this.baseUrl}/`,
      quality: data.quality || '',
      label: data.label || 'PelisFlix',
    });
    if (streams.length === 0) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'no playable stream from embed', { sourceId: this.sourceId });
    }
    return streams;
  }
}
