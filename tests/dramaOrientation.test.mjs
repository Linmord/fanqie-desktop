import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import {
  DRAMA_ORIENTATIONS,
  DRAMA_ORIENTATION_LABEL,
  DRAMA_ORIENTATION_OPTIONS,
  isPortraitVideo,
  normalizeDramaOrientation,
  resolveDramaOrientationPortrait,
} from '../src/services/dramaOrientation.ts';

const readSrc = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('播放方向选项与标签：自动 / 横屏 / 竖屏', () => {
  assert.deepEqual([...DRAMA_ORIENTATIONS], ['auto', 'landscape', 'portrait']);
  assert.deepEqual(DRAMA_ORIENTATION_OPTIONS.map((o) => o.value), ['auto', 'landscape', 'portrait']);
  assert.deepEqual(DRAMA_ORIENTATION_OPTIONS.map((o) => o.label), ['自动', '横屏', '竖屏']);
  assert.equal(DRAMA_ORIENTATION_LABEL.auto, '自动');
  assert.equal(DRAMA_ORIENTATION_LABEL.landscape, '横屏');
  assert.equal(DRAMA_ORIENTATION_LABEL.portrait, '竖屏');
});

test('播放方向归一化：缺省 / null / 非法值回落到 auto，合法值保留', () => {
  assert.equal(normalizeDramaOrientation(undefined), 'auto');
  assert.equal(normalizeDramaOrientation(null), 'auto');
  assert.equal(normalizeDramaOrientation(''), 'auto');
  assert.equal(normalizeDramaOrientation('bogus'), 'auto');
  assert.equal(normalizeDramaOrientation(1), 'auto');
  assert.equal(normalizeDramaOrientation('auto'), 'auto');
  assert.equal(normalizeDramaOrientation('portrait'), 'portrait');
  assert.equal(normalizeDramaOrientation('landscape'), 'landscape');
});

test('旧偏好对象无 orientation 字段时默认 auto，带合法值时保留', () => {
  const legacy = { rate: 1, volume: 1, muted: false, ratio: 'contain', danmakuOn: true, autoNext: true, playMode: 'episode' };
  assert.equal(normalizeDramaOrientation(legacy), 'auto');
  assert.equal(normalizeDramaOrientation({ ...legacy, orientation: null }), 'auto');
  assert.equal(normalizeDramaOrientation({ ...legacy, orientation: 'bad' }), 'auto');
  assert.equal(normalizeDramaOrientation({ ...legacy, orientation: 'portrait' }), 'portrait');
  assert.equal(normalizeDramaOrientation({ ...legacy, orientation: 'landscape' }), 'landscape');
});

test('自动判定按实际视频宽高：横屏视频横屏，竖屏视频竖屏，正方形按横屏', () => {
  assert.equal(isPortraitVideo(640, 360), false);
  assert.equal(isPortraitVideo(360, 640), true);
  assert.equal(isPortraitVideo(1920, 1080), false);
  assert.equal(isPortraitVideo(1080, 1920), true);
  assert.equal(isPortraitVideo(500, 500), false);
  assert.equal(isPortraitVideo(1080, 1081), true);

  assert.equal(resolveDramaOrientationPortrait('auto', 640, 360), false);
  assert.equal(resolveDramaOrientationPortrait('auto', 360, 640), true);
  assert.equal(resolveDramaOrientationPortrait('auto', 1920, 1080), false);
  assert.equal(resolveDramaOrientationPortrait('auto', 1080, 1920), true);
  assert.equal(resolveDramaOrientationPortrait('auto', 720, 720), false);
});

test('自动判定对非法/0 宽高安全回落横屏（不误判竖屏）', () => {
  for (const [w, h] of [
    [0, 0], [0, 640], [640, 0], [-360, 640], [360, -640],
    [NaN, 640], [360, NaN], [Infinity, 640], ['360', '640'], [null, undefined],
  ]) {
    assert.equal(isPortraitVideo(w, h), false, `${String(w)}x${String(h)}`);
    assert.equal(resolveDramaOrientationPortrait('auto', w, h), false, `${String(w)}x${String(h)}`);
  }
});

test('强制档忽略视频宽高：横屏档竖屏视频仍横屏，竖屏档横屏视频仍竖屏', () => {
  assert.equal(resolveDramaOrientationPortrait('landscape', 360, 640), false);
  assert.equal(resolveDramaOrientationPortrait('landscape', 1080, 1920), false);
  assert.equal(resolveDramaOrientationPortrait('landscape', 0, 0), false);
  assert.equal(resolveDramaOrientationPortrait('portrait', 1920, 1080), true);
  assert.equal(resolveDramaOrientationPortrait('portrait', 640, 360), true);
  assert.equal(resolveDramaOrientationPortrait('portrait', 0, 0), true);
});

test('偏好持久化字段与设置页接线', () => {
  const prefs = readSrc('../src/services/playbackPrefs.ts');
  assert.match(prefs, /orientation:\s*DramaOrientation/);
  assert.match(prefs, /orientation:\s*normalizeDramaOrientation\(record\)/);

  const settings = readSrc('../src/pages/Settings/index.tsx');
  assert.match(settings, /播放方向/);
  assert.match(settings, /aria-label="短剧默认播放方向"/);
  assert.match(settings, /DRAMA_ORIENTATIONS\.map/);
  assert.match(settings, /changePlaybackPrefs\(\{\s*orientation:\s*value\s*\}\)/);
  assert.match(settings, /播放页内临时切换横竖屏不会改动这里/);
});

test('播放页回归保护：手动切换不写全局方向偏好，旧每剧 dramaPortrait 不再控制打开/切换', () => {
  const page = readSrc('../src/pages/Drama/index.tsx');
  assert.doesNotMatch(page, /dramaPortrait/);
  assert.doesNotMatch(page, /writePortrait\s*\(/);
  assert.doesNotMatch(page, /readPortrait\s*\(/);

  const toggleStart = page.indexOf('const togglePortraitMode = () => {');
  assert.ok(toggleStart >= 0, '缺少 togglePortraitMode');
  const toggleEnd = page.indexOf('\n  };', toggleStart);
  assert.ok(toggleEnd > toggleStart, '无法定位 togglePortraitMode 函数体');
  const toggleBody = page.slice(toggleStart, toggleEnd);
  assert.doesNotMatch(toggleBody, /patchDramaPlayerPrefs|updateStoredPlayerPrefs|patchAccountState|writePortrait/);
  assert.match(toggleBody, /manualPortraitOverrideRef\.current\s*=\s*true/);
});

test('播放页回归保护：自动判定用真实 video 宽高，且全剧外部 video 分支也会校准', () => {
  const page = readSrc('../src/pages/Drama/index.tsx');
  const syncStart = page.indexOf('const syncPortraitFromVideo = () => {');
  assert.ok(syncStart >= 0, '缺少 syncPortraitFromVideo');
  const syncEnd = page.indexOf('\n  };', syncStart);
  const syncBody = page.slice(syncStart, syncEnd);
  assert.match(syncBody, /getVideoElement\?\.\(\)/);
  assert.match(syncBody, /media\.videoWidth/);
  assert.match(syncBody, /media\.videoHeight/);
  assert.match(syncBody, /resolveDramaOrientationPortrait\(orientationRef\.current/);
  assert.match(syncBody, /manualPortraitOverrideRef\.current/);

  const metaStart = page.indexOf('const onLoadedMetadata = () => {');
  assert.ok(metaStart >= 0, '缺少 onLoadedMetadata');
  const metaEnd = page.indexOf('\n  };', metaStart);
  const metaBody = page.slice(metaStart, metaEnd);
  const syncCall = metaBody.indexOf('syncPortraitFromVideo()');
  const seriesReturn = metaBody.indexOf('if (seriesActiveRef.current) return;');
  assert.ok(syncCall >= 0, 'onLoadedMetadata 未调用方向校准');
  assert.ok(seriesReturn >= 0, 'onLoadedMetadata 缺少全剧早退');
  assert.ok(syncCall < seriesReturn, '方向校准必须在全剧早退之前');

  const media = readSrc('../src/services/dramaMedia.ts');
  assert.match(media, /onVideoResize\?:/);
  assert.match(media, /this\.handlers\.onVideoResize\?\.\(\)/);
  assert.match(page, /onVideoResize:\s*\(\)\s*=>\s*\{\s*syncPortraitFromVideo\(\);/);
});
