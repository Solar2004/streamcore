import { CoreError, ErrorCode } from '../core/errors.js';
import { decodeRef, encodeRef } from '../core/models.js';
import { resolveHostEmbed, toResolvedStreams, extractMediaUrls } from '../resolvers/embed.js';
import { openingTags, attr } from '../core/html.js';

export class BaseAdapter {
  /**
   * @param {{sourceId: string, baseUrl: string, http: import('../core/http.js').HttpClient, config?: object}} opts
   */
  constructor({ sourceId, baseUrl, http, config = {} }) {
    this.sourceId = sourceId;
    this.baseUrl = String(baseUrl || '').replace(/\/+$/, '');
    this.http = http;
    this.config = config;
  }

  url(path) {
    if (/^https?:\/\//i.test(path)) return path;
    return `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  }

  missing(message = 'not implemented') {
    return new CoreError(ErrorCode.UNSUPPORTED, message, { sourceId: this.sourceId });
  }

  encodeRef(obj) {
    return encodeRef({ ...obj, sid: this.sourceId });
  }

  readRef(ref) {
    const data = decodeRef(ref);
    if (!data) throw new CoreError(ErrorCode.BAD_REQUEST, 'malformed stream ref', { sourceId: this.sourceId });
    return data;
  }

  /**
   * Helper: resolve an arbitrary embed URL through the shared free-host chain,
   * converting to the unified ResolvedStream shape.
   */
  async resolveEmbedUrl(url, { referer = '', quality = '', label = '', headers = {}, pageHtml = '' } = {}) {
    let raw = [];
    if (pageHtml) {
      // Caller already fetched the landing page (player.php etc.): pull iframe or direct media.
      const iframe = openingTags(pageHtml, 'iframe')
        .map((t) => attr(t, 'src') || attr(t, 'data-src'))
        .find(Boolean);
      if (iframe) {
        let next;
        try { next = new URL(iframe, url).toString(); } catch { next = ''; }
        if (next) raw = await resolveHostEmbed(this.http, next, { referer: url, quality, label });
      }
      if (raw.length === 0) {
        const direct = extractMediaUrls(pageHtml, url);
        raw = direct.map((u) => ({
          url: u, container: /\.m3u8(?:$|[?#])/i.test(u) ? 'hls' : 'mp4', quality, label,
        }));
      }
    }
    if (raw.length === 0) {
      raw = await resolveHostEmbed(this.http, url, { referer: referer || this.baseUrl, quality, label });
    }
    return toResolvedStreams(raw, {
      sourceId: this.sourceId,
      quality,
      label,
      headers,
      referer: referer || this.baseUrl,
    });
  }

  // Subclasses implement:
  // async search(query): MediaItem[]
  // async getMainPage({kind, page}): MediaItem[]
  // async getDetails(id): MediaItem | null
  // async getEpisodes(id): Episode[]
  // async getStreamSources(id): StreamSource[]
  // async resolveStream(ref): ResolvedStream[]
}
