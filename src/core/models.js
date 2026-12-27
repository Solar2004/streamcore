// Unified data model. Factories validate shape and never throw on absent optional fields.

export const MediaKind = Object.freeze({ MOVIE: 'movie', SERIES: 'series' });

export function buildId(sourceId, kind, key) {
  return `${sourceId}:${kind}:${key}`;
}

export function parseId(id) {
  const parts = String(id || '').split(':');
  return {
    sourceId: parts[0] || '',
    kind: parts[1] || '',
    key: parts.slice(2).join(':'),
  };
}

export function makeMediaItem({
  id, sourceId, kind, key, nativeType, title, year, poster, synopsis, isAnime = false, seasons = undefined,
}) {
  return {
    id,
    sourceId,
    kind,
    key,
    nativeType: nativeType || kind,
    title: String(title || '').trim(),
    year: year ? Number(year) : null,
    type: kind === MediaKind.MOVIE ? 'movie' : 'series',
    poster: poster || null,
    synopsis: String(synopsis || '').trim(),
    ...(isAnime ? { isAnime: true } : {}),
    ...(seasons ? { seasons } : {}),
  };
}

export function makeEpisode({ id, seriesId, sourceId, season, episode, title, overview, poster, key, nativeType }) {
  return {
    id,
    seriesId,
    sourceId,
    season: Number(season) || 0,
    episode: Number(episode) || 0,
    title: String(title || '').trim(),
    overview: String(overview || '').trim(),
    poster: poster || null,
    ...(key ? { key } : {}),
    ...(nativeType ? { nativeType } : {}),
  };
}

/**
 * StreamSource is an unresolved candidate: `ref` is the opaque token the
 * adapter's resolveStream() understands, `url` is for display/debug only.
 */
export function makeStreamSource({ ref, url = '', quality = '', headers = {}, label = '', referer = '', sourceId = '', kind = '' }) {
  return { ref, url, quality: quality || '', headers: headers || {}, label: label || '', referer: referer || '', sourceId, kind };
}

export function makeResolvedStream({ url, quality = '', headers = {}, label = '', referer = '', sourceId = '', container = 'hls' }) {
  return {
    url,
    quality: quality || '',
    headers: headers || {},
    label: label || '',
    referer: referer || '',
    sourceId,
    container,
  };
}

export function encodeRef(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

export function decodeRef(token) {
  try {
    const json = Buffer.from(String(token), 'base64url').toString('utf8');
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' ? obj : null;
  } catch {
    return null;
  }
}

export function toStremioMeta(item) {
  return {
    id: item.id,
    type: item.type,
    name: item.title,
    ...(item.poster ? { poster: item.poster } : {}),
    ...(item.year ? { releaseInfo: String(item.year) } : {}),
    ...(item.synopsis ? { description: item.synopsis } : {}),
    behaviorHints: { defaultVideoId: null },
  };
}

export function toStremioVideo(ep) {
  return {
    id: ep.id,
    seriesId: ep.seriesId,
    season: ep.season,
    episode: ep.episode,
    number: ep.episode,
    title: ep.title || `Episodio ${ep.episode}`,
    ...(ep.overview ? { overview: ep.overview } : {}),
    ...(ep.poster ? { thumbnail: ep.poster } : {}),
  };
}
