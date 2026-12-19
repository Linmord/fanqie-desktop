import assert from 'node:assert/strict';
import test from 'node:test';

import {
  advanceAutoRead,
  autoProgressFill,
  autoProgressOffset,
  autoReadPauseReasons,
  autoReadProgress,
  createAutoReadState,
  resetAutoRead,
  resizeAutoReadDuration,
} from '../src/components/Reader/autoReadEngine.ts';
import {
  READER_ZOOM,
  clampReaderZoom,
  normalizeSettings,
  stepReaderZoom,
} from '../src/components/Reader/options.ts';
import { nextReaderBackLayer } from '../src/components/Reader/backPriority.ts';
import {
  clampPlayerVolume,
  clampVolumePercent,
  playerVolumePercent,
  setPlayerVolumePercent,
  syncPlayerVolumeFromElement,
  togglePlayerMuted,
  volumeStateFromStored,
} from '../src/services/playerVolumeLogic.ts';

test('自动阅读周期持续前进、到左端翻页并回到右端', () => {
  const initial = createAutoReadState(1000);
  const part = advanceAutoRead(initial, 350);
  assert.equal(part.completed, false);
  assert.equal(autoReadProgress(part.state), 0.35);
  assert.equal(autoProgressOffset(0), '100%');
  assert.equal(autoProgressOffset(0.25), '75%');
  assert.equal(autoProgressFill(0.25), '25%');

  const done = advanceAutoRead(part.state, 650);
  assert.equal(done.completed, true);
  assert.equal(autoReadProgress(done.state), 0);

  const overflow = advanceAutoRead({ elapsedMs: 800, durationMs: 1000 }, 350);
  assert.equal(overflow.completed, true);
  assert.equal(autoReadProgress(overflow.state), 0.15);
  assert.equal(autoProgressOffset(1), '0%');
});

test('自动阅读暂停不丢进度，恢复后从剩余时间继续', () => {
  const initial = createAutoReadState(1200);
  const paused = advanceAutoRead(initial, 450).state;
  const stillPaused = paused;
  assert.deepEqual(stillPaused, { elapsedMs: 450, durationMs: 1200 });

  const resumed = advanceAutoRead(stillPaused, 749);
  assert.equal(resumed.completed, false);
  assert.ok(Math.abs(autoReadProgress(resumed.state) - 1199 / 1200) < 1e-9);
  const pageTurn = advanceAutoRead(resumed.state, 1);
  assert.equal(pageTurn.completed, true);
  assert.equal(autoReadProgress(pageTurn.state), 0);
});

test('自动阅读只在翻页重置时归零，改速度按原进度换算', () => {
  const state = advanceAutoRead(createAutoReadState(2000), 500).state;
  const faster = resizeAutoReadDuration(state, 1000);
  assert.equal(faster.durationMs, 1000);
  assert.equal(autoReadProgress(faster), 0.25);

  const reset = resetAutoRead(faster);
  assert.equal(reset.elapsedMs, 0);
  assert.equal(reset.durationMs, 1000);
});

test('所有正文菜单/工具栏/弹层来源都进入统一暂停判断', () => {
  const closed = {
    chrome: false,
    settings: false,
    toc: false,
    cache: false,
    comment: false,
    search: false,
    chapterPreview: false,
    audioMenu: false,
    contextMenu: false,
    domOverlay: false,
  };
  assert.deepEqual(autoReadPauseReasons(closed), []);
  for (const key of Object.keys(closed)) {
    const reasons = autoReadPauseReasons({ ...closed, [key]: true });
    assert.deepEqual(reasons, [key]);
  }
  assert.equal(autoReadPauseReasons(Object.fromEntries(Object.keys(closed).map((key) => [key, true]))).length, 10);
});

test('阅读器返回优先关闭段评与其它前台层，全部关闭后才退出整本书', () => {
  assert.equal(nextReaderBackLayer({}), null);
  assert.equal(nextReaderBackLayer({ comment: true, settings: true }), 'comment');
  assert.equal(nextReaderBackLayer({ toc: true, settings: true }), 'toc');
  assert.equal(nextReaderBackLayer({ settings: true, cache: true }), 'settings');
  assert.equal(nextReaderBackLayer({ cache: true, search: true }), 'cache');
  assert.equal(nextReaderBackLayer({ search: true }), 'search');
});

test('正文与漫画缩放各自覆盖 10%–200%、钳制非法值且互不影响', () => {
  assert.equal(READER_ZOOM.min, 0.1);
  assert.equal(READER_ZOOM.max, 2);
  assert.equal(clampReaderZoom(0.01), 0.1);
  assert.equal(clampReaderZoom(0.1), 0.1);
  assert.equal(clampReaderZoom(2), 2);
  assert.equal(clampReaderZoom(9), 2);
  assert.equal(clampReaderZoom(Number.NaN), 1);
  assert.equal(stepReaderZoom(1.95, 0.1), 2);
  assert.equal(stepReaderZoom(0.15, -0.1), 0.1);

  const normalized = normalizeSettings({ readerZoom: 0.05, comicZoom: 8 });
  assert.equal(normalized.readerZoom, 0.1);
  assert.equal(normalized.comicZoom, 2);
  assert.equal(normalizeSettings({ readerZoom: 0.4 }).comicZoom, 1);
  assert.equal(normalizeSettings({ comicZoom: 1.6 }).readerZoom, 1);
  assert.equal(normalizeSettings({}).comicZoom, 1);
  assert.equal(normalizeSettings({ comicZoom: 0.05 }).comicZoom, 0.1);
});

test('听书音量可静音并恢复，不因归零永久丢失原音量', () => {
  const initial = volumeStateFromStored(0.65);
  assert.equal(playerVolumePercent(initial), 65);

  const muted = togglePlayerMuted(initial);
  assert.equal(muted.muted, true);
  assert.equal(playerVolumePercent(muted), 0);
  assert.equal(muted.volume, 0.65);

  const restored = togglePlayerMuted(muted);
  assert.equal(restored.muted, false);
  assert.equal(playerVolumePercent(restored), 65);

  const draggedToZero = setPlayerVolumePercent(restored, 0);
  assert.equal(draggedToZero.muted, true);
  assert.equal(draggedToZero.volume, 0.65);
  const draggedBack = setPlayerVolumePercent(draggedToZero, 40);
  assert.equal(draggedBack.muted, false);
  assert.equal(playerVolumePercent(draggedBack), 40);
});

test('媒体元素与全局音量双向同步且边界有效', () => {
  const base = volumeStateFromStored(0.7);
  const elementMuted = syncPlayerVolumeFromElement(base, 1, true);
  assert.equal(elementMuted.muted, true);
  assert.equal(elementMuted.volume, 0.7);

  const elementAudible = syncPlayerVolumeFromElement(elementMuted, 0.35, false);
  assert.equal(elementAudible.muted, false);
  assert.equal(elementAudible.volume, 0.35);

  assert.equal(clampPlayerVolume(-1), 0);
  assert.equal(clampPlayerVolume(5), 1);
  assert.equal(clampVolumePercent(-10), 0);
  assert.equal(clampVolumePercent(250), 100);

  const legacyMuted = volumeStateFromStored(0);
  assert.equal(legacyMuted.muted, true);
  assert.equal(togglePlayerMuted(legacyMuted).volume, 1);
});
