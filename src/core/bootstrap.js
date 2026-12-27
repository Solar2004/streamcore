import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { HttpClient } from './http.js';
import { StreamCore } from './service.js';
import { Cuevana3Adapter } from '../adapters/cuevanas3.js';
import { Pelisflix1Adapter } from '../adapters/pelisflix1.js';
import { CinehaxAdapter } from '../adapters/cinehax.js';
import { AnimeonlineAdapter } from '../adapters/animeonline.js';
import { LamovieAdapter } from '../adapters/lamovie.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
export const DEFAULT_CONFIG_PATH = join(ROOT, 'config', 'sources.json');

const ADAPTERS = {
  cuevanas3: Cuevana3Adapter,
  pelisflix1: Pelisflix1Adapter,
  cinehax: CinehaxAdapter,
  animeonline: AnimeonlineAdapter,
  lamovie: LamovieAdapter,
};

export function loadSourcesConfig(env = process.env) {
  const path = env.SC_SOURCES_JSON || DEFAULT_CONFIG_PATH;
  const base = JSON.parse(readFileSync(path, 'utf8'));
  const out = {};
  for (const [sourceId, entry] of Object.entries(base)) {
    const envKey = `SC_BASE_${sourceId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
    const override = env[envKey];
    out[sourceId] = { ...entry, baseUrl: String(override || entry.baseUrl || '').replace(/\/+$/, '') };
  }
  return out;
}

/**
 * Cookies for gated sources (Cloudflare clearance etc.).
 * Precedence: SC_COOKIES_JSON > SC_COOKIES_FILE > config/cookies.json (if present).
 * Shape: { "hostname": { "cookie_name": "value" } }.
 */
export function parseCookieEnv(env = process.env) {
  let merged = {};
  const defaultFile = join(ROOT, 'config', 'cookies.json');
  const file = env.SC_COOKIES_FILE || (existsSync(defaultFile) ? defaultFile : null);
  if (file) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') merged = { ...merged, ...raw };
    } catch { /* ignore malformed cookie file; no secrets leak */ }
  }
  if (env.SC_COOKIES_JSON) {
    try {
      const raw = JSON.parse(env.SC_COOKIES_JSON);
      if (raw && typeof raw === 'object') merged = { ...merged, ...raw };
    } catch { /* ignore malformed env JSON */ }
  }
  return Object.keys(merged).length ? merged : undefined;
}

/**
 * Build the shared HTTP client + adapters + facade.
 * @param {{env?: NodeJS.ProcessEnv, fetchImpl?: Function, config?: object, timeoutMs?: number, retries?: number}} [opts]
 */
export function createCore(opts = {}) {
  const env = opts.env || process.env;
  const config = opts.config || loadSourcesConfig(env);
  const http = new HttpClient({
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs ?? (parseInt(env.SC_HTTP_TIMEOUT_MS || '', 10) || 15000),
    retries: opts.retries ?? (Number.isFinite(parseInt(env.SC_HTTP_RETRIES || '', 10)) ? parseInt(env.SC_HTTP_RETRIES, 10) : 2),
    userAgent: env.SC_USER_AGENT || undefined,
    cookies: parseCookieEnv(env),
  });
  const adapters = new Map();
  for (const [sourceId, entry] of Object.entries(config)) {
    const Klass = ADAPTERS[sourceId];
    if (!Klass || !entry || !entry.baseUrl) continue;
    adapters.set(sourceId, new Klass({ sourceId, baseUrl: entry.baseUrl, http, config: entry }));
  }
  return { core: new StreamCore({ adapters }), http, config, adapters };
}
