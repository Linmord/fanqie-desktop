import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKGROUND_LIMITS,
  BACKGROUND_MOTIONS,
  DEFAULT_BACKGROUND_SETTINGS,
  backgroundMotionToken,
  backgroundPointerResponse,
  backgroundShouldAnimate,
  normalizeBackgroundSettings,
  parseBackgroundSettings,
  serializeBackgroundSettings,
} from '../src/services/backgroundLogic.ts';

test('背景设置把模糊、透明度、遮罩和速度钳制在可用范围', () => {
  assert.equal(BACKGROUND_LIMITS.blur.max, 24);
  assert.equal(BACKGROUND_LIMITS.opacity.min, 0.05);
  const normalized = normalizeBackgroundSettings({
    imageName: '  my-bg.png  ',
    blur: 99,
    opacity: 0,
    speed: 9,
    dim: -1,
    fit: 'stretch',
    motion: 'spin',
  });
  assert.deepEqual(normalized, {
    imageName: 'my-bg.png',
    blur: 24,
    opacity: 0.05,
    fit: 'cover',
    motion: 'float',
    speed: 2,
    dim: 0,
  });
  assert.equal(normalizeBackgroundSettings({ blur: -4, opacity: 3, speed: 0, dim: 5 }).blur, 0);
  assert.equal(normalizeBackgroundSettings({ opacity: 3 }).opacity, 1);
  assert.equal(normalizeBackgroundSettings({ speed: 0 }).speed, 0.25);
  assert.equal(normalizeBackgroundSettings({ dim: 5 }).dim, 0.7);
});

test('背景设置序列化后可无损恢复，坏数据回退默认值', () => {
  const custom = normalizeBackgroundSettings({
    imageName: '夜景.webp',
    blur: 11,
    opacity: 0.63,
    fit: 'contain',
    motion: 'float',
    speed: 1.25,
    dim: 0.4,
  });
  assert.deepEqual(parseBackgroundSettings(serializeBackgroundSettings(custom)), custom);
  assert.deepEqual(parseBackgroundSettings('{broken'), DEFAULT_BACKGROUND_SETTINGS);
  assert.deepEqual(parseBackgroundSettings(null), DEFAULT_BACKGROUND_SETTINGS);
});

test('背景动效 token 覆盖静止、呼吸、漂移、浮游并随速度改变周期', () => {
  assert.deepEqual(BACKGROUND_MOTIONS.map((item) => item.value), ['none', 'breathe', 'drift', 'float']);
  const base = { ...DEFAULT_BACKGROUND_SETTINGS, blur: 0, opacity: 1, fit: 'cover', dim: 0 };
  assert.deepEqual(backgroundMotionToken({ ...base, motion: 'none', speed: 2 }), {
    motion: 'none',
    animationName: 'none',
    durationMs: 0,
  });
  assert.equal(backgroundMotionToken({ ...base, motion: 'breathe', speed: 1 }).animationName, 'app-bg-breathe');
  assert.equal(backgroundMotionToken({ ...base, motion: 'drift', speed: 1 }).animationName, 'app-bg-drift');
  assert.equal(backgroundMotionToken({ ...base, motion: 'float', speed: 1 }).animationName, 'app-bg-float');
  assert.equal(backgroundMotionToken({ ...base, motion: 'float', speed: 0.5 }).durationMs, 44000);
  assert.equal(backgroundMotionToken({ ...base, motion: 'float', speed: 4 }).durationMs, 11000);
});

test('默认无自选背景不启动动效，失焦/隐藏/减少动态时暂停', () => {
  assert.equal(backgroundShouldAnimate({
    hasImage: false,
    motion: 'breathe',
    paused: false,
    reducedMotion: false,
  }), false);
  assert.equal(backgroundShouldAnimate({
    hasImage: true,
    motion: 'none',
    paused: false,
    reducedMotion: false,
  }), false);
  assert.equal(backgroundShouldAnimate({
    hasImage: true,
    motion: 'drift',
    paused: true,
    reducedMotion: false,
  }), false);
  assert.equal(backgroundShouldAnimate({
    hasImage: true,
    motion: 'float',
    paused: false,
    reducedMotion: true,
  }), false);
  assert.equal(backgroundShouldAnimate({
    hasImage: true,
    motion: 'float',
    paused: false,
    reducedMotion: false,
  }), true);
});

test('背景动效由鼠标位置驱动，支持视差、柔光与关闭', () => {
  const viewport = { width: 1000, height: 500 };
  const left = backgroundPointerResponse({ motion: 'float', speed: 1 }, { x: 0, y: 250 }, viewport);
  const right = backgroundPointerResponse({ motion: 'float', speed: 1 }, { x: 1000, y: 250 }, viewport);
  assert.ok(left.translateX > 0);
  assert.ok(right.translateX < 0);
  assert.equal(left.translateX, -right.translateX);
  assert.ok(left.glowOpacity > 0.2);
  assert.equal(left.glowX, 0);

  const glow = backgroundPointerResponse({ motion: 'breathe', speed: 1 }, { x: 800, y: 125 }, viewport);
  assert.equal(glow.translateX, 0);
  assert.ok(glow.glowOpacity > 0);
  assert.equal(glow.glowX, 800);

  const off = backgroundPointerResponse({ motion: 'none', speed: 2 }, { x: 800, y: 125 }, viewport);
  assert.equal(off.glowOpacity, 0);
  assert.equal(off.transitionMs, 0);
});
