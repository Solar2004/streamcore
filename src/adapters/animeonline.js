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
    .replace(/\s+[–|-]\s+Anime\s*Ninja.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeMspUrl(encoded, pk) {
  if (!encoded) return '';
  if (/^https?:\/\//i.test(encoded)) return encoded;
  try {
    const bytes = Buffer.from(encoded, 'base64');
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const key = pk ? pk.charCodeAt(i % pk.length) : 0;
      out += String.fromCharCode(bytes[i] ^ key);
    }
    return /^https?:\/\//i.test(out) ? out : '';
  } catch {
    return '';
  }
}

/**
 * AnimeOnline Ninja / VerAnime.
 *
 * Primary base is the requested `ww3.animeonline.ninja`, but the zone is dead
 * (NXDOMAIN, 2026-12-27) while the same site runs under its successor domain
 * veranime.ninja ("Anime Ninja o AnimeOnline.ninja"). `config.fallbacks`
 * lists live mirrors; the adapter picks the first reachable base once and
 * caches it. Real structure: WordPress 7.2 + Dooplay theme:
 *   search/archive -> HTML cards (article + .details)
 *   detail         -> /anime/{slug}/, episodes inline in .se-c / li.mark-N
 *   playback       -> dooplay_player_option -> POST admin-ajax doo_player_ajax
 *                     -> darkanimes.com MultiServer Pro page -> XOR-obfuscated
 *                     server buttons (pk in #msp-data JSON) -> direct HLS / embeds
 */
export class AnimeonlineAdapter extends BaseAdapter {
  constructor(opts) {
    super(opts);
    const candidates = [opts.baseUrl, ...(Array.isArray(opts.config?.fallbacks) ? opts.config.fallbacks : [])];
    this.candidates = [...new Set(candidates.map((u) => String(u || '').replace(/\/+$/, '')).filter(Boolean))];
    this._basePromise = null;
    /** embedUrl -> { at, sources } for the reader fallback (rate-limited public service). */
    this._readerCache = new Map();
  }

  getBaseCandidates() {
    return this.candidates.length ? this.candidates : [this.baseUrl];
  }

  async detectBase() {
    let challenged = null;
    for (const candidate of this.getBaseCandidates()) {
      try {
        const res = await this.http.request(`${candidate}/wp-json/`, {
          referer: `${candidate}/`,
          headers: { Accept: 'application/json' },
          timeoutMs: Math.min(this.http.timeoutMs, 8000),
          retries: 0,
          allowStatus: [404],
        });
        if (res.status === 200 && /"namespace"|"routes"|"wp-json"/.test(res.text)) {
          this.baseUrl = candidate;
          return candidate;
        }
      } catch (err) {
        if (err && err.code === ErrorCode.CLOUDFLARE_CHALLENGE && !challenged) challenged = candidate;
      }
    }
    if (challenged) {
      this.baseUrl = challenged;
      return challenged;
    }
    throw new CoreError(ErrorCode.SOURCE_UNAVAILABLE, 'all animeonline domains unreachable', { sourceId: this.sourceId });
  }

  async activeBase() {
    if (!this._basePromise) this._basePromise = this.detectBase().catch((err) => { this._basePromise = null; throw err; });
    return this._basePromise;
  }

  parseCards(html, base) {
    const out = [];
    const blocks = String(html || '').match(/<article\b[^>]*>[\s\S]*?<\/article>/gi) || [];
    for (const block of blocks) {
      // Search/archive cards carry a details/title block; related-title cards are just <a><img></a>.
      if (!/class\s*=\s*["'][^"']*\b(?:details|title|contenido)\b/i.test(block)) continue;
      const imgTag = (block.match(/<img\b[^>]*>/i) || [''])[0];

      // Shape A (search): <div class="title"><a href="/anime/slug/">Title</a></div>
      const titleLink = /<div\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
      // Shape B (archive/grid): <a href="/anime/slug/"><div class="data"><h3 class="title">Title</h3><span>2011</span></div></a>
      const h3 = /<h3\b[^>]*class\s*=\s*["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/h3>/i.exec(block);
      let hrefRaw = '';
      let title = '';
      if (titleLink) {
        hrefRaw = titleLink[1];
        title = textOf(titleLink[2]);
      } else if (h3) {
        title = textOf(h3[1]);
        const h3Anchor = /<a\b[^>]*href\s*=\s*["']([^"']*\/anime\/[^"']+)["'][^>]*>[\s\S]*?<h3\b/i.exec(block)
          || /<a\b[^>]*href\s*=\s*["']([^"']*\/anime\/[^"']+)["'][^>]*>/i.exec(block);
        hrefRaw = h3Anchor ? h3Anchor[1] : '';
      } else {
        const anyLink = /<a\b[^>]*href\s*=\s*["']([^"']*\/anime\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(block);
        if (anyLink) { hrefRaw = anyLink[1]; title = textOf(anyLink[2]); }
      }
      if (!hrefRaw) continue;
      const href = absoluteUrl(base, hrefRaw);
      const pm = /\/(anime|animes|serie|series)\/([^/?#]+)/i.exec(hrefRaw);
      if (!pm) continue;
      const slug = pm[2];
      if (!title) title = attr(imgTag, 'alt') || '';
      if (!title || !slug) continue;
      const poster = absoluteUrl(base, attr(imgTag, 'data-src') || attr(imgTag, 'src') || '');
      const yearM = /<span\b[^>]*class\s*=\s*["'][^"']*\byear\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(block)
        || /<div\b[^>]*class\s*=\s*["'][^"']*\bdata\b[^"']*["'][^>]*>[\s\S]*?<span>\s*(\d{4})\s*<\/span>/i.exec(block);
      const year = yearM ? toInt(yearM[1]) : null;
      const synopsisM = /<div\b[^>]*class\s*=\s*["'][^"']*\bcontenido\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(block);
      const synopsis = synopsisM ? textOf(synopsisM[1]) : '';
      out.push(makeMediaItem({
        id: buildId(this.sourceId, 'series', slug),
        sourceId: this.sourceId,
        kind: 'series',
        key: slug,
        nativeType: 'series',
        title: cleanTitle(title),
        year: year && year > 1880 ? year : null,
        poster: poster || null,
        synopsis,
        isAnime: true,
      }));
    }
    return uniqueBy(out, (x) => x.id);
  }

  async search(query) {
    await this.activeBase();
    const html = await this.http.text(this.url(`/?s=${encodeURIComponent(query)}`), { referer: `${this.baseUrl}/` });
    return this.parseCards(html, this.baseUrl).slice(0, 40);
  }

  async getMainPage({ kind = 'series', page = 1 } = {}) {
    await this.activeBase();
    const n = Math.max(1, parseInt(page, 10) || 1);
    const path = n === 1 ? '/anime/' : `/anime/page/${n}/`;
    const html = await this.http.text(this.url(path), { referer: `${this.baseUrl}/` });
    return this.parseCards(html, this.baseUrl);
  }

  parseDetailMetadata(html, base, slug, kind) {
    const h1 = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    let title = h1 ? textOf(h1[1]) : '';
    if (!title) title = cleanTitle(titleTag(html));
    title = cleanTitle(title);
    if (!title) return null;

    const posterTag = /<img\b[^>]*itemprop\s*=\s*["']image["'][^>]*>/i.exec(html)
      || /<div\b[^>]*class\s*=\s*["'][^"']*\bposter\b[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i.exec(html);
    const posterImg = posterTag ? (/<img\b[^>]*>/i.exec(posterTag[0]) || [''])[0] : '';
    const poster = absoluteUrl(base, attr(posterImg, 'src') || attr(posterImg, 'data-src') || metaContent(html, 'og:image') || '');

    const synopsisBlock = /<div\b[^>]*class\s*=\s*["'][^"']*\bwp-content\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i.exec(html);
    const synopsis = synopsisBlock ? textOf(synopsisBlock[1]) : (metaContent(html, 'description') || metaContent(html, 'og:description') || '');

    let year = null;
    const dateTag = /<span\b[^>]*class\s*=\s*["'][^"']*\bdate\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(html);
    if (dateTag) {
      const y = /(19|20)\d{2}/.exec(dateTag[1]);
      if (y) year = parseInt(y[0], 10);
    }
    if (!year) {
      const y2 = /\((\d{4})\)/.exec(titleTag(html));
      if (y2) year = parseInt(y2[1], 10);
    }

    return makeMediaItem({
      id: buildId(this.sourceId, kind, slug),
      sourceId: this.sourceId,
      kind,
      key: slug,
      nativeType: kind,
      title,
      year,
      poster: poster || null,
      synopsis,
      isAnime: true,
    });
  }

  async getDetails(id) {
    await this.activeBase();
    const { kind, key: slug } = parseId(id);
    const type = kind === 'movie' ? 'movie' : 'series';
    const path = type === 'movie' ? `/pelicula/${slug}/` : `/anime/${slug}/`;
    const res = await this.http.request(this.url(path), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return null;
    return this.parseDetailMetadata(res.text, this.baseUrl, slug, type);
  }

  parseEpisodeList(html, seriesId, base) {
    const out = [];
    // Restrict to .se-c blocks when present so related lists do not leak in.
    const seasonBlocks = html.match(/<div\b[^>]*class\s*=\s*["']se-c["'][^>]*>[\s\S]*?(?=<div\b[^>]*class\s*=\s*["']se-c["']|<\/div>\s*<\/div>\s*<!--|$)/gi) || [html];
    for (const block of seasonBlocks) {
      const liRe = /<li\b[^>]*class\s*=\s*["'][^"']*\bmark-\d+\b[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi;
      let m;
      while ((m = liRe.exec(block))) {
        const inner = m[1];
        const numM = /<div\b[^>]*class\s*=\s*["']numerando["'][^>]*>\s*(\d+)\s*-\s*(\d+)\s*<\/div>/i.exec(inner);
        const linkM = /<a\b[^>]*href\s*=\s*["']([^"']*\/ver\/([^/"']+)\/?)["'][^>]*>([\s\S]*?)<\/a>/i.exec(inner);
        if (!linkM) continue;
        const epSlug = linkM[2] || slugFromUrl(linkM[1]);
        if (!epSlug) continue;
        const season = numM ? parseInt(numM[1], 10) : (/(\d+)x(\d+)/i.exec(epSlug)?.[1] ? parseInt(/(\d+)x(\d+)/i.exec(epSlug)[1], 10) : 1);
        const ep = numM ? parseInt(numM[2], 10) : (/(\d+)x(\d+)/i.exec(epSlug)?.[2] ? parseInt(/(\d+)x(\d+)/i.exec(epSlug)[2], 10) : (/(\d+)\/?$/.exec(epSlug)?.[1] ? parseInt(/(\d+)\/?$/.exec(epSlug)[1], 10) : 0));
        const imgTag = (/<img\b[^>]*>/i.exec(inner) || [''])[0];
        const poster = absoluteUrl(base, attr(imgTag, 'src') || attr(imgTag, 'data-src') || '');
        const title = textOf(linkM[3]) || `Episodio ${ep}`;
        out.push(makeEpisode({
          id: buildId(this.sourceId, 'episode', epSlug),
          seriesId,
          sourceId: this.sourceId,
          season: Number.isFinite(season) ? season : 1,
          episode: Number.isFinite(ep) ? ep : 0,
          title,
          overview: '',
          poster: poster || null,
          key: epSlug,
          nativeType: 'episode',
        }));
      }
    }
    return uniqueBy(out, (e) => e.key).sort((a, b) => a.season - b.season || a.episode - b.episode);
  }

  async getEpisodes(id) {
    await this.activeBase();
    const { kind, key: slug } = parseId(id);
    if (kind === 'movie') return [];
    const res = await this.http.request(this.url(`/anime/${slug}/`), { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return [];
    return this.parseEpisodeList(res.text, id, this.baseUrl);
  }

  expandDarkanimes(html, embedUrl) {
    const out = [];
    const dataM = /<script\b[^>]*id\s*=\s*["']msp-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    let data = null;
    if (dataM) { try { data = JSON.parse(dataM[1]); } catch { /* ignore */ } }
    const pk = data && typeof data.pk === 'string' ? data.pk : '';
    const langs = new Map();
    if (data && Array.isArray(data.langs)) {
      for (const l of data.langs) if (l && l.id != null) langs.set(String(l.id), l.name || '');
    }
    const parseButtons = (chunk, langName) => {
      const btnRe = /<button\b[^>]*class\s*=\s*["'][^"']*\bmsp-server\b[^"']*["'][^>]*>([\s\S]*?)<\/button>/gi;
      let bm;
      while ((bm = btnRe.exec(chunk))) {
        const openTag = bm[0].slice(0, bm[0].indexOf('>') + 1);
        const url = decodeMspUrl(attr(openTag, 'data-url') || '', pk);
        if (!url) continue;
        const inner = bm[1];
        const nameM = /class\s*=\s*["'][^"']*msp-server-name[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(inner);
        const descM = /class\s*=\s*["'][^"']*msp-server-desc[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(inner);
        const serverName = (nameM ? textOf(nameM[1]) : '') || 'Online';
        const desc = descM ? textOf(descM[1]) : '';
        const quality = (/(\d{3,4}p|4k)/i.exec(desc) || [])[1] || '';
        const label = [langName, serverName].filter(Boolean).join(' · ');
        out.push(makeStreamSource({
          ref: this.encodeRef({ v: 1, t: 'embed', url, label, quality, desc }),
          url,
          quality,
          headers: {},
          label,
          referer: `${this.baseUrl}/`,
          sourceId: this.sourceId,
          kind: 'embed',
        }));
      }
    };

    const listRe = /<ul\b[^>]*class\s*=\s*["'][^"']*\bmsp-list\b[^"']*["'][^>]*data-lang\s*=\s*["'](\d+)["'][^>]*>([\s\S]*?)<\/ul>/gi;
    let lm;
    let found = 0;
    while ((lm = listRe.exec(html))) {
      parseButtons(lm[2], langs.get(String(lm[1])) || '');
      found += 1;
    }
    if (found === 0) parseButtons(html, '');
    return uniqueBy(out, (s) => s.ref);
  }

  /**
   * darkanimes.com sits behind a Cloudflare challenge for datacenter IPs (Render
   * gets "Just a moment..." while residential hosts get 200). Fall back to a
   * proxy that fetches from an IP Cloudflare lets through and returns the raw
   * page with #msp-data intact:
   *   1) translate.goog (Google Translate proxy) — works from Render
   *   2) r.jina.ai reader in HTML mode (401s from some datacenter ranges)
   * Cached briefly so repeated episode opens don't hammer the proxies.
   */
  async expandViaReader(embedUrl) {
    const cached = this._readerCache.get(embedUrl);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.sources;
    const candidates = [];
    try {
      const u = new URL(embedUrl);
      const host = `${u.hostname.replace(/^www\./, '').replace(/\./g, '-')}.translate.goog`;
      const proxy = new URL(`${u.protocol}//${host}${u.pathname}${u.search}`);
      proxy.searchParams.set('_x_tr_sl', 'auto');
      proxy.searchParams.set('_x_tr_tl', 'es');
      proxy.searchParams.set('_x_tr_hl', 'es');
      candidates.push({ url: proxy.toString(), headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    } catch { /* malformed embed url */ }
    candidates.push({
      url: `https://r.jina.ai/${embedUrl}`,
      headers: { 'X-Return-Format': 'html', Accept: 'text/html,text/plain,*/*' },
    });
    for (const c of candidates) {
      try {
        const res = await this.http.request(c.url, {
          headers: c.headers,
          timeoutMs: 25000,
          retries: 0,
          maxBytes: 4 * 1024 * 1024,
        });
        if (res.status === 200 && /msp-data/.test(res.text)) {
          const sources = this.expandDarkanimes(res.text, embedUrl);
          if (sources.length) {
            if (this._readerCache.size > 50) this._readerCache.clear();
            this._readerCache.set(embedUrl, { at: Date.now(), sources });
            return sources;
          }
        }
      } catch { /* try next reader */ }
    }
    return [];
  }

  async episodePageSources(id, pagePath) {
    const pageUrl = this.url(pagePath);
    const res = await this.http.request(pageUrl, { referer: `${this.baseUrl}/`, allowStatus: [404] });
    if (res.status === 404) return [];
    const html = res.text;
    const options = [];
    const liTags = html.match(/<li\b[^>]*class\s*=\s*["'][^"']*dooplay_player_option[^"']*["'][^>]*>/gi) || [];
    for (const tag of liTags) {
      const dataPost = attr(tag, 'data-post');
      const dataNume = attr(tag, 'data-nume');
      if (!dataPost || !dataNume) continue;
      options.push({ post: dataPost, nume: dataNume, type: attr(tag, 'data-type') || (parseId(id).kind === 'movie' ? 'movie' : 'tv') });
    }

    const sources = [];
    for (const opt of uniqueBy(options, (o) => `${o.type}:${o.post}:${o.nume}`).slice(0, 4)) {
      try {
        const body = new URLSearchParams({ action: 'doo_player_ajax', post: opt.post, nume: opt.nume, type: opt.type }).toString();
        const ajax = await this.http.request(this.url('/wp-admin/admin-ajax.php'), {
          method: 'POST',
          body,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
            Accept: 'application/json, text/javascript, */*; q=0.01',
          },
          referer: pageUrl,
        });
        let parsed;
        try { parsed = JSON.parse(ajax.text); } catch { continue; }
        const embedUrl = parsed && parsed.embed_url ? String(parsed.embed_url) : '';
        if (!/^https?:\/\//i.test(embedUrl)) continue;
        let embedHost = '';
        try { embedHost = new URL(embedUrl).hostname.replace(/^www\./, ''); } catch { continue; }

        if (/(^|\.)darkanimes\.com$/.test(embedHost)) {
          let expanded = [];
          try {
            const embedRes = await this.http.request(embedUrl, { referer: pageUrl, timeoutMs: 20000 });
            expanded = this.expandDarkanimes(embedRes.text, embedUrl);
          } catch { /* direct fetch blocked (Cloudflare challenge on datacenter IPs) */ }
          if (expanded.length === 0) expanded = await this.expandViaReader(embedUrl);
          if (expanded.length) { sources.push(...expanded); continue; }
        }
        const label = parsed.name || parsed.type || 'Online';
        sources.push(makeStreamSource({
          ref: this.encodeRef({ v: 1, t: 'embed', url: embedUrl, label, quality: '' }),
          url: embedUrl,
          quality: '',
          headers: {},
          label,
          referer: `${this.baseUrl}/`,
          sourceId: this.sourceId,
          kind: 'embed',
        }));
      } catch { /* one failed option does not kill the rest */ }
    }

    // Last resort: plain iframes embedded in the page.
    if (sources.length === 0) {
      for (const tag of openingTags(html, 'iframe')) {
        const src = attr(tag, 'data-src') || attr(tag, 'src') || '';
        if (!src || /youtube|youtu\.be|dailymotion|facebook|google/i.test(src)) continue;
        const url = absoluteUrl(this.baseUrl, src);
        if (!url) continue;
        sources.push(makeStreamSource({
          ref: this.encodeRef({ v: 1, t: 'embed', url, label: 'Online', quality: '' }),
          url, quality: '', headers: {}, label: 'Online', referer: `${this.baseUrl}/`,
          sourceId: this.sourceId, kind: 'embed',
        }));
      }
    }

    // Direct playlists first so maxStreams never cuts the reliable server off.
    const rank = (u) => (/\/m3u8\/|\.m3u8(?:$|\?)|\.mp4(?:$|\?)/i.test(u) ? 0 : 1);
    sources.sort((a, b) => rank(a.url) - rank(b.url));
    return uniqueBy(sources, (s) => s.ref);
  }

  async getStreamSources(id) {
    await this.activeBase();
    const parsed = parseId(id);
    if (parsed.kind === 'episode') return this.episodePageSources(id, `/ver/${parsed.key}/`);
    if (parsed.kind === 'movie') return this.episodePageSources(id, `/pelicula/${parsed.key}/`);
    if (parsed.kind === 'series') {
      const eps = await this.getEpisodes(id);
      if (eps.length === 0) return [];
      return this.episodePageSources(eps[0].id, `/ver/${eps[0].key}/`);
    }
    return [];
  }

  async resolveStream(ref) {
    const data = this.readRef(ref);
    if (data.t !== 'embed' || !data.url) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'unknown animeonline ref', { sourceId: this.sourceId });
    }
    await this.activeBase().catch(() => {});
    const streams = await this.resolveEmbedUrl(data.url, {
      referer: `${this.baseUrl}/`,
      quality: data.quality || '',
      label: data.label || 'AnimeOnline',
    });
    if (streams.length === 0) {
      throw new CoreError(ErrorCode.RESOLVE_FAILED, 'no playable stream from embed', { sourceId: this.sourceId });
    }
    return streams;
  }
}
