// Tiny dependency-free HTML helpers. Deliberately not a DOM: adapters only need
// attribute/article-level extraction and every helper fails to an empty value.

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-',
  hellip: '...', laquo: '"', raquo: '"', lsquo: "'", rsquo: "'", ldquo: '"', rdquo: '"',
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú',
  ntilde: 'ñ', Ntilde: 'Ñ', uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç',
  iexcl: '¡', iquest: '¿', ordf: 'ª', ordm: 'º', middot: '·', bull: '•', copy: '©', reg: '®', trade: '™',
};

export function decodeEntities(input) {
  if (!input) return '';
  return String(input)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (m, name) =>
      Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : m);
}

function safeFromCodePoint(n) {
  try { return Number.isFinite(n) ? String.fromCodePoint(n) : ''; } catch { return ''; }
}

export function escapeHtml(input) {
  return String(input ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

/** Strip tags/comments and collapse whitespace. `script`/`style` bodies are removed first. */
export function textOf(html) {
  if (!html) return '';
  return decodeEntities(
    String(html)
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ').trim();
}

/** Read an attribute out of a single tag or any tag fragment. */
export function attr(tagHtml, name) {
  if (!tagHtml) return null;
  const escaped = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`, 'i');
  const m = re.exec(tagHtml);
  if (!m) return null;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

export function firstTag(html, tagName) {
  const m = new RegExp(`<${tagName}\\b[^>]*>`, 'i').exec(html || '');
  return m ? m[0] : '';
}

export function metaContent(html, key) {
  const tags = String(html || '').match(/<meta\b[^>]*>/gi) || [];
  for (const tag of tags) {
    const k = attr(tag, 'property') || attr(tag, 'name') || attr(tag, 'itemprop');
    if (k && k.toLowerCase() === key.toLowerCase()) return attr(tag, 'content') || '';
  }
  return '';
}

export function titleTag(html) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  return m ? textOf(m[1]) : '';
}

export function absoluteUrl(base, href) {
  if (!href) return '';
  const raw = String(href).trim();
  if (!raw) return '';
  try {
    let u;
    if (raw.startsWith('//')) u = new URL('https:' + raw);
    else u = new URL(raw, base.endsWith('/') ? base : base + '/');
    u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

/** Return inner HTML blocks matched by a tag name + optional class regex. */
export function blocksByClass(html, tagName, classPattern) {
  const re = new RegExp(`<${tagName}\\b[^>]*class\\s*=\\s*["'][^"']*${classPattern}[^"']*["'][^>]*>`, 'gi');
  const out = [];
  let m;
  while ((m = re.exec(html || ''))) {
    const start = m.index;
    const open = m[0];
    const close = new RegExp(`</${tagName}\\s*>`, 'i');
    const rest = html.slice(start + open.length);
    const endM = close.exec(rest);
    const end = endM ? start + open.length + endM.index + endM[0].length : -1;
    if (end > start) out.push(html.slice(start, end));
    if (!endM) break;
    re.lastIndex = end;
  }
  return out;
}

/** All opening tags (with attributes) matching a tag name. */
export function openingTags(html, tagName) {
  return String(html || '').match(new RegExp(`<${tagName}\\b[^>]*>`, 'gi')) || [];
}

export function extractJsonLd(html) {
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html || ''))) {
    try { out.push(JSON.parse(m[1].trim())); } catch { /* skip malformed block */ }
  }
  return out;
}

export function slugify(input) {
  return String(input || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Positive integer from a string, or null. */
export function toInt(value) {
  const m = /\d+/.exec(String(value ?? ''));
  if (!m) return null;
  const n = parseInt(m[0], 10);
  return Number.isFinite(n) ? n : null;
}

export function uniqueBy(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = keyFn(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}
