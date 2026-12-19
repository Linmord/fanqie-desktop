import assert from 'node:assert/strict';
import test from 'node:test';

import { imageSrc } from '../src/utils/image.ts';

test('无签名 byteimg HEIC 直接换成 CDN image 模板', () => {
  const url = 'https://p3-novel.byteimg.com/img/novel-static/3abe6a50e39b4b~tplv-1yzifmftcy-expand:200:0:0.heic';
  assert.equal(
    imageSrc(url),
    'https://p3-novel.byteimg.com/img/novel-static/3abe6a50e39b4b~tplv-1yzifmftcy-expand:200:0:0.image',
  );
});

test('签名评论 HEIC 仍交给网关，普通图片保持原样', () => {
  const signed = 'https://p3-reading-sign.fqnovelpic.com/tos-cn-i-x/a4e2~tplv-x.heic?x-expires=1&x-signature=a';
  assert.equal(imageSrc(signed), `/heic-img?url=${encodeURIComponent(signed)}`);
  assert.equal(imageSrc('https://example.com/a.jpg'), 'https://example.com/a.jpg');
});

test('旧签名封面改成无签名 CDN 图', () => {
  const url = 'https://p3-reading-sign.fqnovelpic.com/novel-images/5eee382c~tplv-x.heic?lk3s=1';
  assert.equal(imageSrc(url), 'https://p6-novel.byteimg.com/novel-images/5eee382c~tplv-shrink:320:0.image');
});
