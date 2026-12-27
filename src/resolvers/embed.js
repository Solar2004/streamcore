import { CoreError, ErrorCode } from '../core/errors.js';
import { attr, decodeEntities, openingTags, textOf } from '../core/html.js';
import { makeResolvedStream } from '../core/models.js';

const MEDIA_EXT = /\.(?:m3u8|mp4)(?:$|[?#])/i;

/** Pull playable URLs out of HTML/JS/JSON blobs. Order: HLS first, then MP4. */
export function extractMediaUrls(input, baseUrl = '') {
  if (!input) return [];
  let s = String(input);
  // Decode the common layers once or twice: \/ and \u0026 and &amp;.
  for (let i = 0; i < 2; i++) {
    s = s.replace(/\\u0026/g, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&');
  }
  const found = [];
  const push = (raw) => {
    if (!raw) return;
    let u = decodeEntities(String(raw).trim()).replace(/[\\"'>)\],;]+$/g, '');
    if (u.startsWith('//')) u = 'https:' + u;
    if (!/^https?:\/\//i.test(u)) return;
    if (!MEDIA_EXT.test(u)) return;
    if (/(?:ads?|banner|pixel|analytics|doubleclick|googlesyndication|prebid)/i.test(u)) return;
    try { u = new URL(u).toString(); } catch { return; }
    found.push(u);
  };

  // Full URLs appearing anywhere (JSON values, quoted strings, plain text).
  const re = /https?:\/\/[^\s"'<>\\]+?\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/gi;
  let m;
  while ((m = re.exec(s))) push(m[0]);

  // Relative URLs in src/file/url properties are resolved against the page.
  const relRe = /["']?(?:file|src|url|source|playlist)["']?\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/gi;
  while ((m = relRe.exec(s))) {
    const candidate = m[1];
    if (!/^https?:\/\//i.test(candidate) && baseUrl) {
      try { push(new URL(candidate, baseUrl).toString()); } catch { /* ignore */ }
    } else push(candidate);
  }

  const unique = [...new Set(found)];
  unique.sort((a, b) => score(a) - score(b));
  return unique;
}

function score(url) {
  const hls = /\.m3u8(?:$|[?#])/i.test(url) ? 0 : 100;
  const master = /\bmaster\b|\/master\.m3u8/i.test(url) ? -5 : 0;
  return hls + master;
}

/**
 * Bounded Dean Edwards p.a.c.k.e.r unpacker. No eval: only the string table
 * substitution is evaluated, with hard caps on output size and token count.
 */
export function unpackPacker(source) {
  const m = /eval\(function\(p,a,c,k,e,[dr]\)\{[\s\S]*?\}\('([\s\S]*?)',\s*(\d+),\s*(\d+),\s*'([\s\S]*?)'\.split\('\|'\)/i.exec(source);
  if (!m) return null;
  let payload = m[1].replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  const radix = parseInt(m[2], 10);
  const count = parseInt(m[3], 10);
  const words = m[4].split('|');
  if (!Number.isFinite(radix) || !Number.isFinite(count) || count <= 0 || count > 20000) return null;
  if (payload.length > 1024 * 1024 || words.length > 20000) return null;

  const toBase = (n) => (radix === 62
    ? (n < 10 ? String(n) : n < 36 ? String.fromCharCode(87 + n) : String.fromCharCode(29 + n))
    : n.toString(radix));
  for (let c = count - 1; c >= 0; c--) {
    const token = toBase(c);
    const word = words[c];
    if (!word) continue;
    payload = payload.split(new RegExp('\\b' + token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')).join(word);
  }
  return payload;
}

/** Detect and submit the Dood/vimeos "Loading video..." auto-submit form. */
function parseForm(html) {
  if (!/<form\b/i.test(html)) return null;
  const formTag = (html.match(/<form\b[^>]*>/i) || [''])[0];
  const action = attr(formTag, 'action') || '';
  const fields = {};
  const inputs = openingTags(html, 'input');
  for (const tag of inputs) {
    const name = attr(tag, 'name');
    const type = (attr(tag, 'type') || 'text').toLowerCase();
    if (!name || type === 'submit' || type === 'button' || type === 'checkbox' || type === 'radio') continue;
    fields[name] = attr(tag, 'value') || '';
  }
  return { action, fields, method: (attr(formTag, 'method') || 'GET').toUpperCase() };
}

async function submitChallenge(http, pageUrl, pageHtml, referer) {
  const form = parseForm(pageHtml);
  if (!form || Object.keys(form.fields).length === 0) return null;
  if (!('pg_challenge' in form.fields) && !('op' in form.fields)) return null;
  let action = form.action;
  if (!action) action = pageUrl;
  let target;
  try { target = new URL(action, pageUrl).toString(); } catch { target = pageUrl; }
  const body = new URLSearchParams(form.fields).toString();
  const origin = new URL(pageUrl).origin;
  try {
    const res = await http.request(target, {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Origin': origin,
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      referer: referer || pageUrl,
      retries: 0,
    });
    return res;
  } catch {
    return null;
  }
}

async function resolveNupload(http, html, pageUrl) {
  const offsetMatch = /-\s*(\d{6,})\s*\)/.exec(html);
  if (!offsetMatch) return [];
  const offset = parseInt(offsetMatch[1], 10);
  let base = '';
  // Find every base64 string in the page until one decodes to digit-only payloads.
  const arrayMatch = /var\s+\w+\s*=\s*\[([\s\S]*?)\];/.exec(html);
  const candidates = [];
  if (arrayMatch) candidates.push(...(arrayMatch[1].match(/"[A-Za-z0-9+/=]{8,}"/g) || []).map((s) => s.slice(1, -1)));
  if (candidates.length === 0) return [];
  for (const value of candidates) {
    try {
      const decoded = Buffer.from(value, 'base64').toString('utf8');
      const digits = decoded.replace(/\D/g, '');
      if (!digits) continue;
      const code = parseInt(digits, 10) - offset;
      if (code < 0 || code > 0x10ffff) continue;
      base += String.fromCharCode(code);
    } catch { /* skip bad item */ }
  }
  if (!/^https?:\/\//i.test(base)) return [];
  const session = /sesz\s*=\s*"([^"]+)"/.exec(html);
  const varMatch = /"\?s="\s*\+\s*(\w+)/.exec(html);
  let token = session ? session[1] : '';
  if (!token && varMatch) {
    const re = new RegExp(`${varMatch[1]}\\s*=\\s*"([^"]+)"`);
    const tm = re.exec(html);
    if (tm) token = tm[1];
  }
  if (!token) return [];
  return [`${base}${base.includes('?') ? '&' : '?'}s=${encodeURIComponent(token)}`];
}

async function resolveUnlimplay(http, html, pageUrl) {
  const unescaped = html.replace(/\\"/g, '"').replace(/\\\//g, '/');
  const pairs = [];
  const re = /"([^"]{1,48})"\s*:\s*"(https?:\/\/[^"]+)"/g;
  let m;
  while ((m = re.exec(unescaped))) {
    const label = m[1];
    let url = m[2].replace(/\\u0026/g, '&');
    if (!/^https?:\/\//i.test(url)) continue;
    if (!/unlimplay\.com|\.m3u8|streamwish|vidhide|voe\.sx|filemoon/i.test(url)) continue;
    pairs.push({ label, url });
  }
  const master = pairs.find((p) => /^MasterX$/i.test(p.label))
    || pairs.find((p) => /\/mmv\.php\//i.test(p.url))
    || pairs.find((p) => /\.m3u8(?:$|\?)/i.test(p.url));
  if (!master) return [];
  try {
    const res = await http.request(master.url, {
      referer: 'https://unlimplay.com/',
      headers: { Accept: '*/*' },
      timeoutMs: 20000,
    });
    const finalUrl = res.url || master.url;
    if (/\.m3u8(?:$|[?#])/i.test(finalUrl) || res.text.trimStart().startsWith('#EXTM3U')) {
      return [{ url: finalUrl, container: 'hls', quality: 'auto', label: 'UnlimPlay Master' }];
    }
    const urls = extractMediaUrls(res.text, finalUrl);
    return urls.slice(0, 2).map((u) => ({ url: u, container: /\.m3u8/i.test(u) ? 'hls' : 'mp4', quality: 'auto', label: 'UnlimPlay' }));
  } catch {
    return [{ url: master.url, container: 'hls', quality: 'auto', label: 'UnlimPlay Master' }];
  }
}

async function resolveVimeos(http, pageUrl, html, referer) {
  let doc = html;
  let currentUrl = pageUrl;
  if (/pg_challenge/.test(doc)) {
    const res = await submitChallenge(http, currentUrl, doc, referer);
    if (res && res.status < 400) {
      doc = res.text;
      currentUrl = res.url || pageUrl;
    } else {
      return [];
    }
  }
  // Vimeos/XVS requires the playback credential header on every HLS request.
  const grantMatch = /"pgRuntimeGrant"\s*:\s*\{([^}]+)\}/.exec(doc);
  let credential = '';
  let grantUrl = '';
  if (grantMatch) {
    const block = grantMatch[1];
    const cm = /"credential"\s*:\s*"([0-9a-f]{64})"/i.exec(block);
    const um = /"url"\s*:\s*"([^"]+\.m3u8[^"]*)"/i.exec(block);
    if (cm) credential = cm[1];
    if (um) grantUrl = um[1].replace(/\\\//g, '/').replace(/&amp;/g, '&');
  }
  let urls = grantUrl ? [grantUrl] : extractMediaUrls(doc, currentUrl);
  if (urls.length === 0) {
    const unpacked = unpackPacker(doc);
    if (unpacked) urls = extractMediaUrls(unpacked, currentUrl);
  }
  const headers = credential ? { 'X-XVS-Playback': credential } : {};
  return urls.slice(0, 3).map((u) => ({
    url: u,
    container: /\.m3u8(?:$|[?#])/i.test(u) ? 'hls' : 'mp4',
    quality: 'auto',
    label: 'Vimeos',
    headers,
  }));
}

async function resolveVideoapp(http, pageUrl, html, referer) {
  // The videoapp shell usually contains the signed vimeos embed URL in a script.
  const m = /https:\/\/vimeos\.net\/embed-[^"'\s<>\\]+/.exec(html.replace(/\\\//g, '/'));
  if (!m) return [];
  let vimeosUrl = m[0];
  const res = await http.request(vimeosUrl, { referer: pageUrl, headers: { Accept: 'text/html,*/*' }, timeoutMs: 20000 });
  return resolveVimeos(http, res.url || vimeosUrl, res.text, pageUrl);
}

/** Recursive free-host resolver. Depth-capped at 2 hops. */
export async function resolveHostEmbed(http, pageUrl, opts = {}) {
  const referer = opts.referer || '';
  const depth = opts.depth || 0;
  if (depth > 2) return [];
  let url;
  try { url = new URL(pageUrl).toString(); } catch { return []; }
  const host = new URL(url).hostname.replace(/^www\./, '').toLowerCase();

  if (MEDIA_EXT.test(url)) {
    return [{ url, container: /\.m3u8(?:$|[?#])/i.test(url) ? 'hls' : 'mp4', quality: opts.quality || '', label: opts.label || host }];
  }

  const res = await http.request(url, {
    referer: referer || undefined,
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    timeoutMs: 20000,
    maxBytes: 4 * 1024 * 1024,
  });
  const html = res.text;
  const finalUrl = res.url || url;
  const contentType = String(res.headers?.get?.('content-type') || '');

  // HLS endpoints without an .m3u8 suffix (e.g. player.zilla-networks.com/m3u8/{hash}).
  if (html.trimStart().startsWith('#EXTM3U') || /mpegurl/i.test(contentType)) {
    return [{ url: finalUrl, container: 'hls', quality: opts.quality || '', label: opts.label || host }];
  }

  if (/(^|\.)nupload\.(my|me)$/.test(host)) {
    const urls = await resolveNupload(http, html, finalUrl);
    return urls.map((u) => ({ url: u, container: 'hls', quality: opts.quality || 'HD', label: opts.label || 'Nuupload' }));
  }
  if (host === 'unlimplay.com') {
    return resolveUnlimplay(http, html, finalUrl);
  }
  if (host === 'vimeos.net') {
    return resolveVimeos(http, finalUrl, html, referer);
  }
  if (host === 'videoapp.zip') {
    const vimeos = await resolveVideoapp(http, finalUrl, html, referer);
    if (vimeos.length) return vimeos;
  }

  // Voe and similar: sometimes an unpacked player hides the playlist.
  let urls = extractMediaUrls(html, finalUrl);
  if (urls.length === 0) {
    const unpacked = unpackPacker(html);
    if (unpacked) urls = extractMediaUrls(unpacked, finalUrl);
  }
  if (urls.length > 0) {
    return urls.slice(0, 4).map((u) => ({
      url: u, container: /\.m3u8(?:$|[?#])/i.test(u) ? 'hls' : 'mp4',
      quality: opts.quality || '', label: opts.label || host,
    }));
  }

  // One hop through an iframe / player URL, same host family only.
  const iframe = openingTags(html, 'iframe').map((t) => attr(t, 'data-src') || attr(t, 'src')).find(Boolean);
  if (iframe) {
    let next;
    try { next = new URL(iframe, finalUrl).toString(); } catch { next = ''; }
    if (next && next !== finalUrl) {
      const nested = await resolveHostEmbed(http, next, { referer: finalUrl, depth: depth + 1, quality: opts.quality, label: opts.label });
      if (nested.length) return nested;
    }
  }
  return [];
}

/** Verify the stream responds and looks like HLS/MP4. Returns true/false. */
export async function probeStream(http, stream) {
  try {
    const headers = { ...(stream.headers || {}), Accept: '*/*' };
    if (stream.referer && !headers.Referer) headers.Referer = stream.referer;
    const res = await http.request(stream.url, { headers, timeoutMs: 15000, retries: 1, maxBytes: 2 * 1024 * 1024 });
    if (res.status < 200 || res.status >= 400) return false;
    if (stream.container === 'hls' || /\.m3u8(?:$|[?#])/i.test(stream.url)) {
      return res.text.trimStart().startsWith('#EXTM3U');
    }
    return res.text.length > 0 || res.status === 200;
  } catch {
    return false;
  }
}

export function dedupeResolved(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || !item.url) continue;
    const key = `${item.url}|${item.label || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function toResolvedStreams(raw, ctx = {}) {
  return raw.map((r) => makeResolvedStream({
    url: r.url,
    quality: r.quality || ctx.quality || '',
    label: r.label || ctx.label || '',
    headers: { ...(ctx.headers || {}), ...(r.headers || {}) },
    referer: ctx.referer || '',
    sourceId: ctx.sourceId || '',
    container: r.container || 'hls',
  }));
}

export { CoreError, ErrorCode, textOf };
