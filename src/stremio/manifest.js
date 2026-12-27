export const ADDON_ID = 'org.streamcore.addon';
export const ADDON_VERSION = '0.1.0';

const CATALOG_LABELS = {
  movie: 'Películas',
  series: 'Series',
  anime: 'Anime',
};

const VALID_KINDS = new Set(['movie', 'series', 'anime']);

/** Build catalog descriptors from the sources config. */
export function buildCatalogs(config) {
  const catalogs = [];
  for (const [sourceId, entry] of Object.entries(config || {})) {
    if (!entry || entry.enabled === false) continue;
    const content = Array.isArray(entry.content) && entry.content.length ? entry.content : ['movie', 'series'];
    for (const kind of content) {
      if (!VALID_KINDS.has(kind)) continue;
      const type = kind === 'movie' ? 'movie' : 'series';
      const suffix = kind === 'movie' ? 'movies' : kind === 'series' ? 'series' : 'anime';
      catalogs.push({
        sourceId,
        kind,
        type,
        id: `${sourceId}-${suffix}`,
        name: `${entry.label || sourceId} · ${CATALOG_LABELS[kind]}`,
        extra: [
          { name: 'search', isRequired: false },
          { name: 'skip', isRequired: false },
        ],
      });
    }
  }
  return catalogs;
}

export function buildManifest(config, sourceIds) {
  const catalogs = buildCatalogs(config);
  const manifestCatalogs = catalogs.map(({ type, id, name, extra }) => ({ type, id, name, extra }));
  const prefixes = [...new Set([
    ...sourceIds.map((id) => `${id}:`),
  ])];
  return {
    id: ADDON_ID,
    version: ADDON_VERSION,
    name: 'StreamCore ES',
    description: 'Catálogo unificado (Cuevana 3, PelisFlix, CineHax, AnimeOnline, LaMovie) con resolución de streams.',
    logo: 'https://raw.githubusercontent.com/recloudstream/cloudstream/master/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png',
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series'],
    idPrefixes: prefixes,
    catalogs: manifestCatalogs,
    behaviorHints: { adult: false },
  };
}

export function catalogMatchesKind(item, kind) {
  if (!item) return false;
  if (kind === 'movie') return item.kind === 'movie';
  if (kind === 'anime') return item.isAnime === true || item.nativeType === 'animes';
  return item.kind === 'series' && !item.isAnime;
}
