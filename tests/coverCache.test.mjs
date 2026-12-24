import assert from 'node:assert/strict';
import test from 'node:test';

import { coverBackgroundSrc, coverSrc, cssUrlValue, isProxyableCover, stableCoverKey } from '../src/services/coverCache.ts';

const SIGNED_A = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc123~tplv-noop.jpeg?lk3s=8d963091&x-expires=1000&x-signature=a%2Bb%3D';
const SIGNED_B = 'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc123~tplv-noop.jpeg?lk3s=8d963091&x-expires=9999&x-signature=zzz';

function decodeKey(src) {
  const raw = src.replace('/cover-img/', '').split('?')[0];
  return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

test('封面稳定 key 只去掉 query/fragment', () => {
  assert.equal(
    stableCoverKey(SIGNED_A),
    'https://p3-reading-sign.fqnovelpic.com/novel-pic/abc123~tplv-noop.jpeg',
  );
  assert.equal(stableCoverKey(''), '');
  assert.equal(stableCoverKey(SIGNED_A + '#frag'), stableCoverKey(SIGNED_A));
});

test('换签名不改 key，所以换集不会换地址', () => {
  assert.deepEqual(decodeKey(coverSrc(SIGNED_A)), decodeKey(coverSrc(SIGNED_B)));
});

test('封面地址转成 /cover-img/<base64url>&src=签名地址', () => {
  const src = coverSrc(SIGNED_A);
  assert.ok(src.startsWith('/cover-img/'));
  assert.ok(src.includes('?src='));
  const decoded = decodeKey(src);
  assert.ok(!decoded.includes('?'), 'key 里不能带 query，否则永远命中不了缓存');
  assert.ok(!decoded.includes('#'));
  // key 段必须是 base64url 安全字符集（网关只认这套）
  const keyPart = src.replace('/cover-img/', '').split('?')[0];
  assert.match(keyPart, /^[A-Za-z0-9_-]+$/);
});

test('背景图地址必须带 ?src= 以便首次未命中回源，且 key 跨签名稳定', () => {
  const bg = coverBackgroundSrc(SIGNED_A);
  assert.ok(bg.startsWith('/cover-img/'));
  assert.ok(bg.includes('?src='), '网关首次未命中只认 ?src= 回源，不带会 403');
  assert.equal(bg, `/cover-img/${bg.replace('/cover-img/', '').split('?')[0]}?src=${encodeURIComponent(SIGNED_A)}`);
  assert.deepEqual(decodeKey(bg), decodeKey(coverBackgroundSrc(SIGNED_B)));
});

test('CSS url() 值转义引号、括号与换行，不能逃出 url()', () => {
  assert.equal(cssUrlValue('/cover-img/abc?src=x'), 'url("/cover-img/abc?src=x")');
  assert.equal(cssUrlValue('a") ; background:url(evil)\n'), 'url("a\\"\\) ; background:url\\(evil\\)")');
  const unsafe = cssUrlValue('https://x/a") ; color:red\r\n\f');
  assert.ok(!/[\r\n\f]/.test(unsafe));
  assert.equal(unsafe, 'url("https://x/a\\"\\) ; color:red")');
});

test('非番茄 CDN 与本地资源原样放行', () => {
  assert.equal(coverSrc('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(coverSrc('/offline-cover/123'), '/offline-cover/123');
  assert.equal(coverSrc('data:image/png;base64,AAA'), 'data:image/png;base64,AAA');
  assert.equal(coverBackgroundSrc(''), '');
  assert.equal(isProxyableCover('https://p6-novel.byteimg.com/novel-pic/a~tplv-x.image'), true);
  assert.equal(isProxyableCover('https://evil.example.com/a.jpg'), false);
});

test('已经转过的地址不再套一层', () => {
  const once = coverSrc(SIGNED_A);
  assert.equal(coverSrc(once), once);
  assert.equal(coverBackgroundSrc(once), once);
});
