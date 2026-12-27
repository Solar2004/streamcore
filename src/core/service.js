import { CoreError, ErrorCode, asCoreError } from './errors.js';
import { parseId } from './models.js';

export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try { results[i] = await fn(items[i], i); }
      catch (err) { results[i] = { __error: err }; }
    }
  });
  await Promise.all(workers);
  return results;
}

/** Facade over all adapters. Every call is scoped to one source except searchAll. */
export class StreamCore {
  /** @param {{adapters: Map<string, import('../adapters/base.js').BaseAdapter>}} opts */
  constructor({ adapters }) {
    this.adapters = adapters;
    /** (source|id|probe|max) -> { at, value } — short TTL so repeat opens skip upstream. */
    this._streamCache = new Map();
  }

  listSources() {
    return [...this.adapters.keys()];
  }

  getAdapter(sourceId) {
    const adapter = this.adapters.get(String(sourceId || ''));
    if (!adapter) throw new CoreError(ErrorCode.UNSUPPORTED, `unknown source: ${sourceId}`, {});
    return adapter;
  }

  checkId(sourceId, id) {
    const parsed = parseId(id);
    if (!id || parsed.sourceId !== sourceId) {
      throw new CoreError(ErrorCode.BAD_REQUEST, 'id does not belong to source', { sourceId });
    }
    return parsed;
  }

  async search(sourceId, query) {
    const adapter = this.getAdapter(sourceId);
    const q = String(query || '').trim();
    if (!q) return [];
    try { return await adapter.search(q); }
    catch (err) { throw asCoreError(err, ErrorCode.INTERNAL, sourceId); }
  }

  async searchAll(query) {
    const q = String(query || '').trim();
    if (!q) return [];
    const entries = [...this.adapters.entries()];
    const settled = await Promise.allSettled(entries.map(([, a]) => a.search(q)));
    return settled.map((res, i) => {
      const sourceId = entries[i][0];
      if (res.status === 'fulfilled') return { sourceId, ok: true, items: res.value };
      const err = asCoreError(res.reason, ErrorCode.INTERNAL, sourceId);
      return { sourceId, ok: false, items: [], error: err.toJSON() };
    });
  }

  async getMainPage(sourceId, kind, page = 1) {
    const adapter = this.getAdapter(sourceId);
    try { return await adapter.getMainPage({ kind, page }); }
    catch (err) { throw asCoreError(err, ErrorCode.INTERNAL, sourceId); }
  }

  async getDetails(sourceId, id) {
    this.checkId(sourceId, id);
    const adapter = this.getAdapter(sourceId);
    let item;
    try { item = await adapter.getDetails(id); }
    catch (err) { throw asCoreError(err, ErrorCode.INTERNAL, sourceId); }
    if (!item) throw new CoreError(ErrorCode.NOT_FOUND, 'item not found', { sourceId });
    if (!item.sourceId) item.sourceId = sourceId;
    return item;
  }

  async getEpisodes(sourceId, id) {
    this.checkId(sourceId, id);
    const adapter = this.getAdapter(sourceId);
    try { return await adapter.getEpisodes(id); }
    catch (err) { throw asCoreError(err, ErrorCode.INTERNAL, sourceId); }
  }

  async getStreamSources(sourceId, id) {
    this.checkId(sourceId, id);
    const adapter = this.getAdapter(sourceId);
    try { return await adapter.getStreamSources(id); }
    catch (err) { throw asCoreError(err, ErrorCode.INTERNAL, sourceId); }
  }

  async resolveStream(sourceId, ref) {
    const adapter = this.getAdapter(sourceId);
    try { return await adapter.resolveStream(ref); }
    catch (err) { throw asCoreError(err, ErrorCode.RESOLVE_FAILED, sourceId); }
  }

  /**
   * Resolve every candidate for one media id. One dead embed never kills the
   * rest. With `probe: true` only HTTP-verified playable streams survive.
   */
  async getStreams(sourceId, id, opts = {}) {
    const maxStreams = opts.maxStreams ?? 12;
    const envTtl = parseInt(process.env.SC_STREAM_CACHE_MS || '', 10);
    const ttlMs = opts.cacheTtlMs ?? (Number.isFinite(envTtl) ? envTtl : 4 * 60_000);
    const cacheKey = `${sourceId}|${id}|${opts.probe ? 'p' : 'n'}|${maxStreams}`;
    if (!opts.bypassCache && ttlMs > 0) {
      const hit = this._streamCache.get(cacheKey);
      if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    }
    const sources = await this.getStreamSources(sourceId, id);
    const chosen = sources.slice(0, maxStreams);
    const resolved = await mapLimit(chosen, opts.concurrency ?? 3, async (source) => {
      try {
        const streams = await this.resolveStream(sourceId, source.ref);
        return streams.map((s) => ({
          ...s,
          label: s.label || source.label,
          quality: s.quality || source.quality,
        }));
      } catch {
        return [];
      }
    });
    let streams = resolved.flatMap((r) => (Array.isArray(r) ? r : []));
    const seen = new Set();
    streams = streams.filter((s) => {
      if (!s || !s.url || seen.has(s.url)) return false;
      seen.add(s.url);
      return true;
    });
    if (opts.probe && streams.length) {
      const { probeStream } = await import('../resolvers/embed.js');
      const checks = await mapLimit(streams, 3, async (s) => (await probeStream(this.getAdapter(sourceId).http, s) ? s : null));
      streams = checks.filter(Boolean);
    }
    const result = { sources, streams };
    if (ttlMs > 0 && streams.length > 0) {
      if (this._streamCache.size > 300) {
        const oldest = [...this._streamCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 50);
        for (const [k] of oldest) this._streamCache.delete(k);
      }
      this._streamCache.set(cacheKey, { at: Date.now(), value: result });
    }
    return result;
  }
}
