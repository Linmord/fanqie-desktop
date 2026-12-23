import assert from 'node:assert/strict';
import test from 'node:test';

import { useDramaPip } from '../src/stores/dramaPip.ts';

function makeSnapshot(overrides = {}) {
  return {
    seriesId: 'A',
    videoId: 'a-ep1',
    index: 1,
    title: 'A 剧',
    time: 0,
    playing: true,
    rate: 1,
    danmakuOn: true,
    quality: '',
    effectiveQuality: '720p',
    portrait: false,
    fullscreen: false,
    inPageFullscreen: false,
    ...overrides,
  };
}

const savedView = { portrait: false, fullscreen: true, inPageFullscreen: true };

function resetStore() {
  useDramaPip.setState({ mode: 'main', snapshot: null, seq: 0, savedView: null });
}

test('换剧清理：A 剧浮窗进入 B 剧后 store 就地作废，savedView 不残留', () => {
  resetStore();
  useDramaPip.getState().setSavedView(savedView);
  const seqA = useDramaPip.getState().enterInPage(makeSnapshot());
  assert.equal(seqA, 1);
  assert.equal(useDramaPip.getState().mode, 'inpage');
  assert.equal(useDramaPip.getState().snapshot?.seriesId, 'A');
  assert.deepEqual(useDramaPip.getState().savedView, savedView);

  // 从书架点进 B 剧：页面挂载时发现浮窗归属 A 剧，清理回 main
  const changed = useDramaPip.getState().reconcileInPagePipForSeries('B');
  assert.equal(changed, true);
  const after = useDramaPip.getState();
  assert.equal(after.mode, 'main');
  assert.equal(after.snapshot, null);
  assert.equal(after.savedView, null);
  assert.equal(after.seq, seqA + 1, '清理必须递增 seq，旧浮窗持有者随之失效');

  // B 剧主播放器接管并写新快照；离开 B 剧收成 B 自己的浮窗
  const snapB = makeSnapshot({ seriesId: 'B', videoId: 'b-ep2', index: 2, title: 'B 剧' });
  useDramaPip.getState().setSnapshot(snapB);
  useDramaPip.getState().setSavedView(savedView);
  const seqB = useDramaPip.getState().enterInPage(snapB);
  assert.equal(seqB, seqA + 2);
  assert.equal(useDramaPip.getState().mode, 'inpage');
  assert.equal(useDramaPip.getState().snapshot?.seriesId, 'B');
  assert.equal(useDramaPip.getState().snapshot?.videoId, 'b-ep2');
  assert.equal(useDramaPip.getState().snapshot?.playing, true);
  assert.deepEqual(useDramaPip.getState().savedView, savedView);
});

test('同剧进页保留：浮窗归属当前 seriesId 时不动状态机', () => {
  resetStore();
  useDramaPip.getState().setSavedView(savedView);
  useDramaPip.getState().enterInPage(makeSnapshot());
  const before = useDramaPip.getState();

  const changed = useDramaPip.getState().reconcileInPagePipForSeries('A');
  assert.equal(changed, false);
  const after = useDramaPip.getState();
  assert.equal(after.mode, 'inpage');
  assert.deepEqual(after.snapshot, before.snapshot);
  assert.deepEqual(after.savedView, savedView);
  assert.equal(after.seq, before.seq);
});

test('回到播放页恢复：backToMain 保留快照进度与 savedView，由页面消费后清空', () => {
  resetStore();
  useDramaPip.getState().setSavedView(savedView);
  useDramaPip.getState().enterInPage(makeSnapshot({ time: 12 }));
  assert.equal(useDramaPip.getState().seq, 1);

  const seqMain = useDramaPip.getState().backToMain(makeSnapshot({ time: 42, playing: false }));
  assert.equal(seqMain, 2);
  const restored = useDramaPip.getState();
  assert.equal(restored.mode, 'main');
  assert.equal(restored.snapshot?.seriesId, 'A');
  assert.equal(restored.snapshot?.time, 42);
  assert.equal(restored.snapshot?.playing, false);
  assert.deepEqual(restored.savedView, savedView, 'savedView 由播放页恢复 effect 读取后清空');

  useDramaPip.getState().setSavedView(null);
  assert.equal(useDramaPip.getState().savedView, null);
  // 恢复后回 main 的同一部剧不再被换剧清理误伤
  assert.equal(useDramaPip.getState().reconcileInPagePipForSeries('A'), false);
  assert.equal(useDramaPip.getState().snapshot?.seriesId, 'A');
});

test('关闭浮窗：exitPip 清空快照与 savedView 并递增 seq', () => {
  resetStore();
  useDramaPip.getState().setSavedView(savedView);
  useDramaPip.getState().enterInPage(makeSnapshot());
  useDramaPip.getState().exitPip();
  const state = useDramaPip.getState();
  assert.equal(state.mode, 'main');
  assert.equal(state.snapshot, null);
  assert.equal(state.savedView, null);
  assert.equal(state.seq, 2);
});

test('换剧清理只针对页内浮窗，main/native 状态不被误改', () => {
  resetStore();
  useDramaPip.getState().setSnapshot(makeSnapshot());
  assert.equal(useDramaPip.getState().reconcileInPagePipForSeries('B'), false);
  assert.equal(useDramaPip.getState().mode, 'main');
  assert.equal(useDramaPip.getState().snapshot?.seriesId, 'A');

  useDramaPip.getState().enterNative(makeSnapshot());
  const seqNative = useDramaPip.getState().seq;
  assert.equal(useDramaPip.getState().reconcileInPagePipForSeries('B'), false);
  assert.equal(useDramaPip.getState().mode, 'native');
  assert.equal(useDramaPip.getState().seq, seqNative);
});
