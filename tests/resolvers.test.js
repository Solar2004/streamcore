import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractMediaUrls, unpackPacker, parseVimeosGrant, parseUnlimplayCandidates,
} from '../src/resolvers/embed.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
import { decodeRef, encodeRef } from '../src/core/models.js';
import { HttpClient } from '../src/core/http.js';
import { CoreError, ErrorCode } from '../src/core/errors.js';

test('extractMediaUrls handles escaped JSON and ranks HLS first', () => {
  const body = String.raw`{"file":"https:\/\/cdn.example.com\/a\/video.mp4","hls":"https:\/\/cdn.example.com\/b\/master.m3u8?x=1\u0026y=2","ad":"https:\/\/ads.example.com\/pixel.mp4"}`;
  const urls = extractMediaUrls(body, 'https://site.example/');
  assert.equal(urls[0], 'https://cdn.example.com/b/master.m3u8?x=1&y=2');
  assert.ok(urls.some((u) => u.endsWith('/a/video.mp4')));
  assert.ok(urls.every((u) => !u.includes('pixel')));
});

test('extractMediaUrls resolves relative player sources', () => {
  const urls = extractMediaUrls(`<script>player.setup({ file: "/hls/123/index.m3u8" })</script>`, 'https://play.example/e/abc');
  assert.deepEqual(urls, ['https://play.example/hls/123/index.m3u8']);
});

test('unpackPacker decodes a Dean Edwards packer block without eval', () => {
  const packed = `eval(function(p,a,c,k,e,d){e=function(c){return c};if(!''.replace(/^/,String)){while(c--){d[c]=k[c]||c}k=[function(e){return d[e]}];e=function(){return'\\\\w+'};c=1};while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+e(c)+'\\\\b','g'),k[c])}}return p}('0="1";2("3")',4,4,'file|https://x.example/a.m3u8|fetch|ok'.split('|'),0,{}))`;
  const out = unpackPacker(packed);
  assert.ok(out);
  assert.match(out, /file="https:\/\/x\.example\/a\.m3u8"/);
  assert.match(out, /fetch\("ok"\)/);
});

test('parseVimeosGrant reads XVSPlaybackGuard.create and legacy pgRuntimeGrant', () => {
  const cred = 'a'.repeat(64);
  const url = 'https://p2.vimeos.zip/hls2/pg/03/00004/abc_,n,h,.urlset/master.m3u8?pg=1&s=2';
  const current = `<script>window.xvsPlayback = XVSPlaybackGuard.create({"credential":"${cred}","url":"${url}"});</script>`;
  const g1 = parseVimeosGrant(current);
  assert.equal(g1.credential, cred);
  assert.equal(g1.url, url);

  const legacy = `<script>var x={"pgRuntimeGrant":{"credential":"${cred}","url":"${url}"},"other":1}</script>`;
  const g2 = parseVimeosGrant(legacy);
  assert.equal(g2.credential, cred);
  assert.equal(g2.url, url);

  assert.deepEqual(parseVimeosGrant('<html>no player here</html>'), { credential: '', url: '' });
});

test('parseUnlimplayCandidates extracts every mirror from finalizePlayer JSON', () => {
  const html = readFileSync(join(HERE, 'fixtures', 'unlimplay_embed.html'), 'utf8');
  const candidates = parseUnlimplayCandidates(html);
  assert.ok(candidates.length >= 10);
  const names = candidates.map((c) => c.label);
  assert.ok(names.includes('MasterX'));
  assert.ok(names.some((n) => /vimeos/i.test(n)));
  assert.ok(candidates.every((c) => /^https?:\/\//.test(c.url)));
});

test('encodeRef/decodeRef round-trip and reject garbage', () => {
  const token = encodeRef({ v: 1, t: 'embed', url: 'https://x.example' });
  assert.deepEqual(decodeRef(token), { v: 1, t: 'embed', url: 'https://x.example' });
  assert.equal(decodeRef('not-base64!!!'), null);
});

test('HttpClient retries transient failures and caps responses', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (calls === 1) {
      return { url, status: 503, ok: false, headers: new Headers(), text: async () => 'down' };
    }
    return { url, status: 200, ok: true, headers: new Headers({ 'content-type': 'text/plain' }), text: async () => 'ok' };
  };
  const http = new HttpClient({ fetchImpl, retries: 1, backoffMs: 1, timeoutMs: 500 });
  const res = await http.text('https://example.test/');
  assert.equal(res, 'ok');
  assert.equal(calls, 2);

  let bodyCalls = 0;
  const big = new HttpClient({
    fetchImpl: async (url) => {
      bodyCalls += 1;
      return { url, status: 200, ok: true, headers: new Headers({ 'content-length': '999999' }), text: async () => 'x' };
    },
    maxBytes: 100,
    retries: 0,
  });
  await assert.rejects(() => big.text('https://example.test/big'), (e) => e instanceof CoreError && e.code === ErrorCode.UPSTREAM_HTTP);
  assert.equal(bodyCalls, 1);
});

test('HttpClient sends parent-domain cookies to subdomains', () => {
  const http = new HttpClient({
    cookies: {
      'animeonline.ninja': { cf_clearance: 'clear-me', __cf_bm: 'bm' },
      'ww3.animeonline.ninja': { extra: 'one' },
    },
  });
  const header = http.cookieHeader('ww3.animeonline.ninja');
  assert.match(header, /cf_clearance=clear-me/);
  assert.match(header, /__cf_bm=bm/);
  assert.match(header, /extra=one/);
  assert.equal(http.cookieHeader('other.example'), '');
});

test('HttpClient detects Cloudflare challenge pages', async () => {
  const http = new HttpClient({
    fetchImpl: async (url) => ({
      url, status: 403, ok: false, headers: new Headers(),
      text: async () => '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>',
    }),
    retries: 0,
  });
  await assert.rejects(() => http.text('https://cf.example/'), (e) => e instanceof CoreError && e.code === ErrorCode.CLOUDFLARE_CHALLENGE);
});
