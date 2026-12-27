// Bounded core errors. Upstream details stay in `detail`; public serialization is
// always { code, message, sourceId } so stack traces and raw HTML never leak.
export const ErrorCode = Object.freeze({
  BAD_REQUEST: 'BAD_REQUEST',
  NOT_FOUND: 'NOT_FOUND',
  SOURCE_UNAVAILABLE: 'SOURCE_UNAVAILABLE',
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  UPSTREAM_HTTP: 'UPSTREAM_HTTP',
  CLOUDFLARE_CHALLENGE: 'CLOUDFLARE_CHALLENGE',
  PARSE: 'PARSE',
  UNSUPPORTED: 'UNSUPPORTED',
  RESOLVE_FAILED: 'RESOLVE_FAILED',
  INTERNAL: 'INTERNAL',
});

export class CoreError extends Error {
  /**
   * @param {string} code key of ErrorCode
   * @param {string} message short public message
   * @param {{sourceId?: string, status?: number, detail?: string, retryable?: boolean}} [extra]
   */
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'CoreError';
    this.code = code;
    this.sourceId = extra.sourceId;
    this.status = extra.status;
    this.detail = extra.detail;
    this.retryable = Boolean(extra.retryable);
  }

  toJSON() {
    const out = { code: this.code, message: this.message };
    if (this.sourceId) out.sourceId = this.sourceId;
    return out;
  }
}

export function asCoreError(err, fallbackCode = ErrorCode.INTERNAL, sourceId) {
  if (err instanceof CoreError) {
    if (!err.sourceId && sourceId) err.sourceId = sourceId;
    return err;
  }
  const message = err && typeof err.message === 'string' ? err.message.slice(0, 160) : 'unknown error';
  return new CoreError(fallbackCode, message || 'unknown error', { sourceId });
}

export function errorResponse(err) {
  const ce = asCoreError(err);
  return { ok: false, error: ce.toJSON() };
}
