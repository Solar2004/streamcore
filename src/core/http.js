import { CoreError, ErrorCode } from './errors.js';

export const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const CF_MARKERS = [
  'just a moment...', 'cf-browser-verification', 'cf_chl_opt', '/cdn-cgi/challenge-platform',
  'checking your browser before accessing',
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One HTTP client abstraction for all adapters: retry, timeout, cookie jar,
 * UA override, size cap. `fetchImpl` is injectable for fixture tests.
 */
export class HttpClient {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 15000;
    this.retries = options.retries ?? 2;
    this.userAgent = options.userAgent || DEFAULT_UA;
    this.maxBytes = options.maxBytes ?? 6 * 1024 * 1024;
    this.backoffMs = options.backoffMs ?? 300;
    this.sleeper = options.sleeper || sleep;
    /** host -> Map(name -> {value, expires}) */
    this.jar = new Map();
    if (options.cookies) {
      for (const [host, cookies] of Object.entries(options.cookies)) {
        for (const [name, value] of Object.entries(cookies)) this.setCookie(host, name, value);
      }
    }
  }

  setCookie(host, name, value, expires) {
    const key = host.toLowerCase();
    if (!this.jar.has(key)) this.jar.set(key, new Map());
    this.jar.get(key).set(name, { value, expires: expires ?? null });
  }

  cookieHeader(host) {
    const key = String(host || '').toLowerCase();
    if (!key) return '';
    // Domain-style cookies: config may key cookies under the apex (animeonline.ninja)
    // while the request goes to ww3.animeonline.ninja. Parents are applied first so
    // the exact-host entry wins on name collisions.
    const labels = key.split('.');
    const candidates = [];
    for (let i = 0; i < labels.length; i++) candidates.push(labels.slice(i).join('.'));
    candidates.reverse();
    const now = Date.now();
    const combined = new Map();
    for (const candidate of candidates) {
      const map = this.jar.get(candidate);
      if (!map) continue;
      for (const [name, c] of map) {
        if (c.expires && c.expires < now) { map.delete(name); continue; }
        combined.set(name, c.value);
      }
    }
    if (combined.size === 0) return '';
    return [...combined].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  absorbSetCookies(host, responseHeaders) {
    let list = [];
    if (typeof responseHeaders.getSetCookie === 'function') list = responseHeaders.getSetCookie();
    else {
      const single = responseHeaders.get('set-cookie');
      if (single) list = [single];
    }
    for (const raw of list) {
      const [pair, ...attrs] = String(raw).split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let expires = null;
      for (const a of attrs) {
        const [k, v] = a.trim().split('=');
        if (k && k.toLowerCase() === 'max-age' && v) expires = Date.now() + parseInt(v, 10) * 1000;
        if (k && k.toLowerCase() === 'expires' && v && !expires) {
          const t = Date.parse(v);
          if (Number.isFinite(t)) expires = t;
        }
      }
      this.setCookie(host, name, value, expires);
    }
  }

  /**
   * @param {string} url
   * @param {{method?: string, headers?: Record<string,string>, body?: string|Uint8Array, timeoutMs?: number, retries?: number, maxBytes?: number, allowStatus?: number[], referer?: string}} opts
   * @returns {Promise<{status:number, url:string, headers:Headers, text:string}>}
   */
  async request(url, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const retries = opts.retries ?? this.retries;
    const maxBytes = opts.maxBytes ?? this.maxBytes;
    const allowStatus = new Set(opts.allowStatus || []);
    const parsed = new URL(url);
    const headers = {
      'User-Agent': this.userAgent,
      'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
      'Accept-Language': 'es-ES,es;q=0.9,en;q=0.7',
      ...(opts.headers || {}),
    };
    if (opts.referer) headers.Referer = opts.referer;
    if (method !== 'GET' && method !== 'HEAD' && !headers['Content-Type'] && opts.body) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
    }
    const cookie = this.cookieHeader(parsed.hostname);
    if (cookie && !headers.Cookie) headers.Cookie = cookie;

    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      let res;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: opts.body,
          redirect: 'follow',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const name = err && err.name;
        const isTimeout = name === 'TimeoutError' || name === 'AbortError';
        lastError = new CoreError(
          isTimeout ? ErrorCode.UPSTREAM_TIMEOUT : ErrorCode.SOURCE_UNAVAILABLE,
          isTimeout ? 'upstream timed out' : 'upstream unreachable',
          { status: 0, detail: String(err && err.message || err), retryable: true }
        );
        if (attempt < retries) { await this.sleeper(this.backoffMs * 2 ** attempt); continue; }
        throw lastError;
      }

      this.absorbSetCookies(parsed.hostname, res.headers);
      const len = Number(res.headers.get('content-length') || 0);
      if (len > maxBytes) {
        try { await res.body?.cancel(); } catch { /* ignore */ }
        throw new CoreError(ErrorCode.UPSTREAM_HTTP, 'response exceeds size cap', { status: res.status });
      }
      let text;
      try {
        text = await res.text();
      } catch (err) {
        lastError = new CoreError(ErrorCode.SOURCE_UNAVAILABLE, 'upstream read failed', {
          status: res.status, detail: String(err && err.message || err), retryable: true,
        });
        if (attempt < retries) { await this.sleeper(this.backoffMs * 2 ** attempt); continue; }
        throw lastError;
      }
      if (text.length > maxBytes) text = text.slice(0, maxBytes);

      if (res.status === 403 || res.status === 503 || /^Just a moment/i.test(text.slice(0, 200))) {
        if (CF_MARKERS.some((m) => text.toLowerCase().includes(m))) {
          throw new CoreError(ErrorCode.CLOUDFLARE_CHALLENGE, 'cloudflare challenge', { status: res.status });
        }
      }
      if (!res.ok && !allowStatus.has(res.status)) {
        lastError = new CoreError(ErrorCode.UPSTREAM_HTTP, `upstream http ${res.status}`, {
          status: res.status, retryable: RETRY_STATUS.has(res.status),
        });
        if (RETRY_STATUS.has(res.status) && attempt < retries) {
          await this.sleeper(this.backoffMs * 2 ** attempt);
          continue;
        }
        throw lastError;
      }
      return { status: res.status, url: res.url || url, headers: res.headers, text };
    }
    throw lastError || new CoreError(ErrorCode.SOURCE_UNAVAILABLE, 'request failed');
  }

  async text(url, opts = {}) {
    return (await this.request(url, opts)).text;
  }

  async json(url, opts = {}) {
    const res = await this.request(url, opts);
    try {
      return { ...res, data: JSON.parse(res.text) };
    } catch {
      throw new CoreError(ErrorCode.PARSE, 'upstream returned invalid json', { status: res.status });
    }
  }
}
