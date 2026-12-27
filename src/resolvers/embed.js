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

/** Read the JSON object literal after `marker(` using a string-aware brace scan. */
function readObjectAfter(source, marker, fromIndex = 0) {
  let idx = source.indexOf(marker, fromIndex);
  let start = -1;
  while (idx !== -1) {
    let s = idx + marker.length;
    while (s < source.length && /\s/.test(source[s])) s++;
    if (source[s] === '{') { start = s; break; }
    idx = source.indexOf(marker, idx + marker.length);
  }
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { text: source.slice(start, i + 1), end: i + 1 };
    }
  }
  return null;
}

/** Pull every {server -> url} entry out of UnLimPlay's finalizePlayer()/__ulpRun() blobs. */
export function parseUnlimplayCandidates(html) {
  const source = String(html || '');
  const out = [];
  const seen = new Set();
  const add = (lang, name, url) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
    const clean = url.replace(/\\u0026/g, '&').replace(/&amp;/g, '&').replace(/\\\//g, '/');
    if (seen.has(clean)) return;
    seen.add(clean);
    out.push({ lang, label: name, url: clean });
  };
  const ingest = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const [lang, servers] of Object.entries(obj)) {
      if (!servers || typeof servers !== 'object') continue;
      for (const [name, url] of Object.entries(servers)) add(lang, name, url);
    }
  };

  // Current page prints raw JSON inside finalizePlayer({...}); older variants wrap
  // it in __ulpRun("hash", ["{...escaped...}"]).
  let cursor = 0;
  for (;;) {
    const block = readObjectAfter(source, 'finalizePlayer(', cursor);
    if (!block) break;
    cursor = block.end;
    try { ingest(JSON.parse(block.text)); } catch { /* skip malformed block */ }
  }
  if (out.length === 0) {
    const m = /__ulpRun\(\s*"[^"]*"\s*,\s*(\[[\s\S]*?\])\s*\)/.exec(source);
    if (m) {
      try {
        for (const raw of JSON.parse(m[1])) {
          try { ingest(JSON.parse(raw)); } catch { /* skip */ }
        }
      } catch { /* skip */ }
    }
  }
  return out;
}

function unlimplayRank(candidate) {
  const name = String(candidate.label || '').toLowerCase();
  if (/masterx/.test(name) || /\/mmv\.php\//i.test(candidate.url)) return 0;
  if (/vimeos/.test(name) || /vimeos\.net\//i.test(candidate.url)) return 1;
  if (/^x(?:movie|serie|series)/.test(name) || /\/mf\.php\?man=/i.test(candidate.url)) return 2;
  return 3;
}

/**
 * UnLimPlay embeds carry ~10 mirrors (MasterX/mmv.php, Vimeos, XSerie, Voe…).
 * Any one of them can be 502 at any moment, so walk the ranked list until at
 * least one (max two) verified playlist is found. Never return an unverified URL.
 */
async function resolveUnlimplayCandidate(http, c, timeoutMs = 6000) {
  const label = c.lang ? `UnLimPlay · ${c.label}` : 'UnLimPlay';
  if (/\/mmv\.php\//i.test(c.url) || /\.m3u8(?:$|[?#])/i.test(c.url)) {
    try {
      const res = await http.request(c.url, {
        referer: 'https://unlimplay.com/',
        headers: { Accept: '*/*' },
        timeoutMs,
        retries: 0,
        maxBytes: 2 * 1024 * 1024,
      });
      const finalUrl = res.url || c.url;
      if (/\.m3u8(?:$|[?#])/i.test(finalUrl) || res.text.trimStart().startsWith('#EXTM3U')) {
        return [{ url: finalUrl, container: 'hls', quality: 'auto', label }];
      }
    } catch { /* mirror down */ }
    return [];
  }
  try {
    const nested = await resolveHostEmbed(http, c.url, {
      referer: 'https://unlimplay.com/',
      quality: 'auto',
      label,
      timeoutMs: 8000,
      retries: 0,
    });
    const verified = [];
    for (const s of nested.slice(0, 2)) {
      const candidate = { ...s, label };
      if (await probeStream(http, candidate)) verified.push(candidate);
    }
    return verified;
  } catch {
    return [];
  }
}

async function resolveUnlimplay(http, html, pageUrl) {
  const candidates = parseUnlimplayCandidates(html).sort((a, b) => unlimplayRank(a) - unlimplayRank(b));
  const masters = candidates.filter((c) => unlimplayRank(c) === 0);
  const vimeos = candidates.filter((c) => unlimplayRank(c) === 1);
  const rest = candidates.filter((c) => unlimplayRank(c) > 1);
  const out = [];
  const started = Date.now();
  const deadlineMs = 24000;

  // 1) One MasterX/mmv mirror first (fast when healthy, 5 s cap when not).
  if (masters.length) {
    const got = await resolveUnlimplayCandidate(http, masters[0], 5000);
    if (got.length) out.push(...got);
  }
  // 2) The Vimeos mirror as the reliable backup (same player family as Cuevana).
  if (vimeos.length && Date.now() - started < deadlineMs) {
    const got = await resolveUnlimplayCandidate(http, vimeos[0]);
    if (got.length) out.push(...got);
  }
  // 3) Nothing verified yet: walk the remaining masters and hosts with a small budget.
  if (out.length === 0) {
    const fallbacks = [...masters.slice(1, 3), ...rest];
    let attempts = 0;
    for (const c of fallbacks) {
      if (attempts >= 4 || Date.now() - started > deadlineMs) break;
      attempts += 1;
      const got = await resolveUnlimplayCandidate(http, c, 5000);
      if (got.length) { out.push(...got); break; }
    }
  }
  return out;
}

/**
 * Vimeos/XVS grant. Two shapes exist:
 *   2026-12+: window.xvsPlayback = XVSPlaybackGuard.create({"credential":"<64hex>","url":"https://…m3u8"});
 *   legacy:   …"pgRuntimeGrant":{"credential":"<64hex>","url":"https://…m3u8"}…
 * Every HLS playlist/segment request needs `X-XVS-Playback: <credential>` or 403.
 */
export function parseVimeosGrant(doc) {
  const source = String(doc || '');
  const guard = /XVSPlaybackGuard\.create\(\s*(\{[\s\S]*?\})\s*\)/.exec(source);
  if (guard) {
    try {
      const g = JSON.parse(guard[1]);
      if (
        g && typeof g.credential === 'string' && /^[0-9a-f]{64}$/i.test(g.credential)
        && typeof g.url === 'string' && /^https?:\/\//i.test(g.url)
      ) {
        return { credential: g.credential, url: g.url.replace(/\\u0026/g, '&').replace(/&amp;/g, '&') };
      }
    } catch { /* fall through to legacy shape */ }
  }
  const legacy = /"pgRuntimeGrant"\s*:\s*\{([^}]+)\}/.exec(source);
  if (legacy) {
    const block = legacy[1];
    const cm = /"credential"\s*:\s*"([0-9a-f]{64})"/i.exec(block);
    const um = /"url"\s*:\s*"([^"]+\.m3u8[^"]*)"/i.exec(block);
    if (cm || um) {
      return {
        credential: cm ? cm[1] : '',
        url: um ? um[1].replace(/\\\//g, '/').replace(/&amp;/g, '&') : '',
      };
    }
  }
  return { credential: '', url: '' };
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
  const grant = parseVimeosGrant(doc);
  let urls = grant.url ? [grant.url] : extractMediaUrls(doc, currentUrl);
  if (urls.length === 0) {
    const unpacked = unpackPacker(doc);
    if (unpacked) urls = extractMediaUrls(unpacked, currentUrl);
  }
  const headers = grant.credential ? { 'X-XVS-Playback': grant.credential } : {};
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

  // UnLimPlay's Cloudflare WAF blocks /f/embed/* for datacenter IPs ("Attention Required"
  // 403 on Render) while the origin routes %2f exactly the same. Percent-encode the slash
  // so the embed page (with its finalizePlayer mirror list) is reachable from any host.
  if (host === 'unlimplay.com') {
    url = url.replace(/^((?:https?:)?\/\/[^/]+\/)f\/embed\//i, '$1f%2fembed/');
  }

  if (MEDIA_EXT.test(url)) {
    return [{ url, container: /\.m3u8(?:$|[?#])/i.test(url) ? 'hls' : 'mp4', quality: opts.quality || '', label: opts.label || host }];
  }

  const timeoutMs = opts.timeoutMs ?? 20000;
  const res = await http.request(url, {
    referer: referer || undefined,
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    timeoutMs,
    retries: opts.retries,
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
    // ibra.lat's edge answers 403 to segment requests that lack the browser UA,
    // the site Referer or the Origin header (ExoPlayer sends none of them).
    let origin = '';
    try { origin = new URL(referer).origin; } catch { /* no referer given */ }
    const headers = {
      'User-Agent': http.userAgent,
      ...(origin && origin !== 'null' ? { Origin: origin } : {}),
    };
    return urls.map((u) => ({
      url: u, container: 'hls', quality: opts.quality || 'HD', label: opts.label || 'Nuupload',
      headers,
    }));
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
      const nested = await resolveHostEmbed(http, next, {
        referer: finalUrl, depth: depth + 1, quality: opts.quality, label: opts.label,
        timeoutMs: opts.timeoutMs, retries: opts.retries,
      });
      if (nested.length) return nested;
    }
  }
  return [];
}

function firstPlaylistUri(text) {
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    return line;
  }
  return '';
}

/**
 * Verify the stream responds and is really playable. For HLS that means more
 * than a 200 on the manifest: follow the first variant playlist and fetch the
 * first media segment with the same headers the player will use. A manifest
 * that loads while its segments 403 (wrong UA/Origin, edge stub) is not a stream.
 */
export async function probeStream(http, stream) {
  try {
    const headers = { ...(stream.headers || {}), Accept: '*/*' };
    if (stream.referer && !headers.Referer) headers.Referer = stream.referer;
    const isHls = stream.container === 'hls' || /\.m3u8(?:$|[?#])/i.test(stream.url);
    const res = await http.request(stream.url, { headers, timeoutMs: 15000, retries: 1, maxBytes: 2 * 1024 * 1024 });
    if (res.status < 200 || res.status >= 400) return false;
    if (!isHls) return res.text.length > 0 || res.status === 200;
    if (!res.text.trimStart().startsWith('#EXTM3U')) return false;

    let base = res.url || stream.url;
    let body = res.text;
    // Master playlist -> variant playlist -> first media segment (max 2 hops).
    for (let hop = 0; hop < 2; hop++) {
      const uri = firstPlaylistUri(body);
      if (!uri) return true;
      let next;
      try { next = new URL(uri, base).toString(); } catch { return true; }
      const child = await http.request(next, {
        headers, timeoutMs: 15000, retries: 1, maxBytes: 8 * 1024 * 1024, allowStatus: [403, 404, 410],
      });
      if (child.status >= 400) {
        // Cloudflare WAF blocks datacenter IPs on some edges (player.zilla-networks.com/segs
        // answers 403 "Attention Required"). The device may pass from its own IP, so keep the
        // manifest-verified stream as a soft pass; a plain nginx 403 (no cf-ray) still fails.
        const server = String(child.headers?.get?.('server') || '');
        const cfRay = child.headers?.get?.('cf-ray') || '';
        const cfEdge = Boolean(cfRay) || /cloudflare/i.test(server);
        if (child.status === 403 && cfEdge) return true;
        return false;
      }
      if (!child.text.trimStart().startsWith('#EXTM3U')) return true;
      base = child.url || next;
      body = child.text;
    }
    return true;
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
