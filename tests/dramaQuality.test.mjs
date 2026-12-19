import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isDirectPlayableDramaCodec,
  pickDramaPlaybackQuality,
  pickDramaQuality,
  resolutionHeight,
} from '../src/services/dramaQuality.ts';

const list = [
  { label: '360p', width: 642, height: 360, bitrate: 222785, codec: 'bytevc1', default: false, url: '' },
  { label: '480p', width: 854, height: 480, bitrate: 311762, codec: 'bytevc1', default: false, url: '' },
  { label: '540p', width: 962, height: 540, bitrate: 322781, codec: 'bytevc1', default: false, url: '' },
  { label: '720p', width: 1282, height: 720, bitrate: 359691, codec: 'bytevc1', default: true, url: '' },
  { label: '1080p', width: 1924, height: 1080, bitrate: 619401, codec: 'bytevc1', default: false, url: '' },
];

test('没有设置过清晰度时自动选最高档', () => {
  assert.equal(pickDramaQuality(list, ''), '1080p');
});

test('设置过且存在同档时用同档', () => {
  assert.equal(pickDramaQuality(list, '720p'), '720p');
  assert.equal(pickDramaQuality(list, '1080P'), '1080p');
});

test('设置过但这一集缺该档时选高度最接近的', () => {
  const partial = list.filter((item) => item.label !== '1080p');
  assert.equal(pickDramaQuality(partial, '1080p'), '720p');
  assert.equal(pickDramaQuality(partial, '540p'), '540p');
  assert.equal(pickDramaQuality(partial, '480p'), '480p');
  // 900p 到 720p / 1080p 距离相同，按「同距离优先更高」给 1080p
  assert.equal(pickDramaQuality(list, '900p'), '1080p');
});

test('标签高度解析兼容 4K / 大写 P', () => {
  assert.equal(resolutionHeight('720P'), 720);
  assert.equal(resolutionHeight('4K'), 2160);
  assert.equal(resolutionHeight('原始'), 0);
});

test('播放选到 VVC 档时改选同集可直接硬解的档位', () => {
  const mixed = [
    { label: '360p', width: 642, height: 360, bitrate: 190000, codec: 'bytevc2', default: false, url: '' },
    { label: '480p', width: 854, height: 480, bitrate: 280000, codec: 'bytevc2', default: false, url: '' },
    { label: '720p', width: 1282, height: 720, bitrate: 400000, codec: 'bytevc2', default: true, url: '' },
    { label: '1080p', width: 1922, height: 1080, bitrate: 1000000, codec: 'bytevc1', default: false, url: '' },
  ];
  assert.equal(pickDramaQuality(mixed, '720p'), '720p');
  assert.equal(pickDramaPlaybackQuality(mixed, '720p'), '1080p');
  assert.equal(pickDramaPlaybackQuality(mixed, ''), '1080p');
  assert.equal(pickDramaPlaybackQuality(list, '720p'), '720p');
  const allVvc = mixed.map((item) => ({ ...item, codec: 'bytevc2' }));
  assert.equal(pickDramaPlaybackQuality(allVvc, '720p'), '720p');
  assert.equal(isDirectPlayableDramaCodec('bytevc1'), true);
  assert.equal(isDirectPlayableDramaCodec('bytevc2'), false);
});
