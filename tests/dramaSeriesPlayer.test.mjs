import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SERIES_HIGH_WATER_SEC,
  SERIES_LOW_WATER_SEC,
  SERIES_SEGMENT_WINDOW_SEC,
  advanceSeriesFetchCursor,
  advanceSeriesFetchCursorTo,
  buildSeriesTimeline,
  episodeStartOffset,
  findEpisodeIndex,
  findUnlockedEpisodeIndex,
  isSeriesFetchDone,
  locateGlobalTime,
  lockedEpisodeAt,
  nextSeriesBackpressureState,
  planSeriesSegmentRequest,
  updateTimelineForDuration,
} from '../src/services/dramaSeriesPlayer.ts';

function episodes() {
  return [
    { videoId: 'ep1', index: 1, duration: 10, needUnlock: false, title: '第一集' },
    { videoId: 'ep2', index: 2, duration: 12, needUnlock: false, title: '第二集' },
    { videoId: 'ep3', index: 3, duration: 8, needUnlock: false, title: '第三集' },
  ];
}

test('buildSeriesTimeline 累加各集起点与全剧总时长', () => {
  const timeline = buildSeriesTimeline(episodes());
  assert.equal(timeline.totalDuration, 30);
  assert.deepEqual(timeline.episodes.map((ep) => ep.start), [0, 10, 22]);
  assert.deepEqual(timeline.episodes.map((ep) => ep.videoId), ['ep1', 'ep2', 'ep3']);
  assert.equal(timeline.episodes[1].title, '第二集');
  // 非法时长按 0 占位，非法集号回退到顺序号
  const fallback = buildSeriesTimeline([
    { videoId: 'a', index: 0, duration: Number.NaN },
    { videoId: 'b', index: -2, duration: '6' },
  ]);
  assert.equal(fallback.episodes[0].index, 1);
  assert.equal(fallback.episodes[0].duration, 0);
  assert.equal(fallback.episodes[1].index, 2);
  assert.equal(fallback.episodes[1].duration, 6);
  assert.equal(fallback.totalDuration, 6);
  assert.equal(fallback.episodes[1].start, 0);
  assert.equal(buildSeriesTimeline([]).totalDuration, 0);
  assert.equal(locateGlobalTime(buildSeriesTimeline([]), 5).episodeIndex, -1);
});

test('locateGlobalTime 边界归属下一集，负数/超界 clamp 到 [0, total]', () => {
  const timeline = buildSeriesTimeline(episodes());
  assert.deepEqual(locateGlobalTime(timeline, 0), {
    episodeIndex: 0, localTime: 0, globalTime: 0, atEnd: false,
  });
  assert.equal(locateGlobalTime(timeline, 9.5).episodeIndex, 0);
  assert.equal(locateGlobalTime(timeline, 9.5).localTime, 9.5);
  // 10 秒正好是第 2 集起点
  const boundary = locateGlobalTime(timeline, 10);
  assert.equal(boundary.episodeIndex, 1);
  assert.equal(boundary.localTime, 0);
  assert.equal(boundary.globalTime, 10);
  // 22 秒正好是第 3 集起点
  const boundary2 = locateGlobalTime(timeline, 22);
  assert.equal(boundary2.episodeIndex, 2);
  assert.equal(boundary2.localTime, 0);
  // 第 3 集内部
  const inside = locateGlobalTime(timeline, 25);
  assert.equal(inside.episodeIndex, 2);
  assert.equal(inside.localTime, 3);
  assert.equal(inside.atEnd, false);
  // 最后一集末尾
  const end = locateGlobalTime(timeline, 30);
  assert.equal(end.episodeIndex, 2);
  assert.equal(end.localTime, 8);
  assert.equal(end.globalTime, 30);
  assert.equal(end.atEnd, true);
  // 负数与超界 clamp
  const negative = locateGlobalTime(timeline, -5);
  assert.equal(negative.episodeIndex, 0);
  assert.equal(negative.localTime, 0);
  assert.equal(negative.globalTime, 0);
  const overflow = locateGlobalTime(timeline, 999);
  assert.equal(overflow.episodeIndex, 2);
  assert.equal(overflow.localTime, 8);
  assert.equal(overflow.globalTime, 30);
  assert.equal(overflow.atEnd, true);
  const nan = locateGlobalTime(timeline, Number.NaN);
  assert.equal(nan.episodeIndex, 0);
  assert.equal(nan.localTime, 0);
});

test('findEpisodeIndex / episodeStartOffset', () => {
  const timeline = buildSeriesTimeline(episodes());
  assert.equal(findEpisodeIndex(timeline, 'ep1'), 0);
  assert.equal(findEpisodeIndex(timeline, 'ep3'), 2);
  assert.equal(findEpisodeIndex(timeline, 'missing'), -1);
  assert.equal(episodeStartOffset(timeline, 0), 0);
  assert.equal(episodeStartOffset(timeline, 1), 10);
  assert.equal(episodeStartOffset(timeline, 2), 22);
  assert.equal(episodeStartOffset(timeline, 99), 0);
});

test('updateTimelineForDuration 用真实时长修正总时长并保持已播放位置', () => {
  const timeline = buildSeriesTimeline(episodes());
  // 当前在第 2 集播到一半（全局 16s，集内 6s），第 2 集真实时长 20s
  const updated = updateTimelineForDuration(timeline, 1, 20, 16);
  assert.equal(updated.timeline.totalDuration, 38);
  assert.deepEqual(updated.timeline.episodes.map((ep) => ep.start), [0, 10, 30]);
  // 在第 2 集内按比例保持（6/12 = 0.5 → 10s）
  assert.equal(updated.globalTime, 20);
  // 在后续集内保持同一集与集内偏移（第 3 集 25s = 集内 3s → 新起点 30 + 3）
  const later = updateTimelineForDuration(timeline, 1, 20, 25);
  assert.equal(later.globalTime, 33);
  // 在更早的集内位置不变
  const earlier = updateTimelineForDuration(timeline, 1, 20, 4);
  assert.equal(earlier.globalTime, 4);
  // 时长未变时原样返回
  const same = updateTimelineForDuration(timeline, 1, 12, 16);
  assert.equal(same.timeline, timeline);
  assert.equal(same.globalTime, 16);
});

test('lockedEpisodeAt / findUnlockedEpisodeIndex 处理 needUnlock 集', () => {
  const list = episodes();
  list[1].needUnlock = true;
  const timeline = buildSeriesTimeline(list);
  assert.equal(lockedEpisodeAt(timeline, 0), null);
  assert.equal(lockedEpisodeAt(timeline, 9.9), null);
  // 边界 10s 归属未解锁的第 2 集
  assert.equal(lockedEpisodeAt(timeline, 10), 1);
  assert.equal(lockedEpisodeAt(timeline, 15), 1);
  assert.equal(lockedEpisodeAt(timeline, 22), null);
  assert.equal(findUnlockedEpisodeIndex(list, 0), 0);
  assert.equal(findUnlockedEpisodeIndex(list, 1), 2);
  assert.equal(findUnlockedEpisodeIndex(list, 2), 2);
  assert.equal(findUnlockedEpisodeIndex(list, 3), -1);
  assert.equal(findUnlockedEpisodeIndex(list, -5), 0);
  const allLocked = list.map((ep) => ({ ...ep, needUnlock: true }));
  assert.equal(findUnlockedEpisodeIndex(allLocked, 0), -1);
});

test('背压滞回状态机：领先 >45s 暂停，<15s 恢复', () => {
  assert.equal(SERIES_HIGH_WATER_SEC, 45);
  assert.equal(SERIES_LOW_WATER_SEC, 15);
  assert.equal(nextSeriesBackpressureState(false, 0), null);
  assert.equal(nextSeriesBackpressureState(false, 45), null);
  assert.equal(nextSeriesBackpressureState(false, 45.01), 'pause');
  assert.equal(nextSeriesBackpressureState(true, 45), null);
  assert.equal(nextSeriesBackpressureState(true, 15), null);
  assert.equal(nextSeriesBackpressureState(true, 14.99), 'resume');
  assert.equal(nextSeriesBackpressureState(false, Number.NaN), null);
  assert.equal(nextSeriesBackpressureState(false, Number.POSITIVE_INFINITY), null);
  // 完整滞回循环：拉高 → 暂停 → 消耗到低水位 → 恢复
  let paused = false;
  let ahead = 30;
  assert.equal(nextSeriesBackpressureState(paused, ahead), null);
  ahead = 50;
  const a = nextSeriesBackpressureState(paused, ahead);
  assert.equal(a, 'pause');
  paused = true;
  ahead = 20;
  assert.equal(nextSeriesBackpressureState(paused, ahead), null);
  ahead = 10;
  const b = nextSeriesBackpressureState(paused, ahead);
  assert.equal(b, 'resume');
  paused = false;
});

test('planSeriesSegmentRequest 按窗口连续拉取并跨集前进', () => {
  const timeline = buildSeriesTimeline(episodes());
  assert.equal(SERIES_SEGMENT_WINDOW_SEC, 4);
  // 第 1 集 10s：0,4,8 → 12 自动进入第 2 集
  const seen = [];
  let cursor = { episodeIndex: 0, localStart: 0 };
  for (let guard = 0; guard < 20; guard += 1) {
    const plan = planSeriesSegmentRequest(timeline, cursor);
    if (!plan.request) break;
    seen.push({
      videoId: plan.request.videoId,
      localStart: plan.request.localStart,
      base: plan.request.base,
      windowSec: plan.request.windowSec,
    });
    cursor = advanceSeriesFetchCursor(plan.cursor, plan.request.windowSec);
  }
  assert.deepEqual(seen.map((s) => `${s.videoId}@${s.localStart}`), [
    'ep1@0', 'ep1@4', 'ep1@8',
    'ep2@0', 'ep2@4', 'ep2@8',
    'ep3@0', 'ep3@4',
  ]);
  assert.deepEqual(seen.filter((s) => s.videoId === 'ep2').map((s) => s.base), [10, 10, 10]);
  assert.deepEqual(seen.filter((s) => s.videoId === 'ep3').map((s) => s.base), [22, 22]);
  assert.ok(seen.every((s) => s.windowSec === 4));
  const donePlan = planSeriesSegmentRequest(timeline, cursor);
  assert.equal(donePlan.done, true);
  assert.equal(donePlan.request, null);
  assert.equal(isSeriesFetchDone(timeline, cursor), true);
  assert.equal(isSeriesFetchDone(timeline, { episodeIndex: 0, localStart: 0 }), false);
});

test('planSeriesSegmentRequest 遇 needUnlock 集停住且不越界', () => {
  const list = episodes();
  list[1].needUnlock = true;
  const timeline = buildSeriesTimeline(list);
  let cursor = { episodeIndex: 0, localStart: 8 };
  const first = planSeriesSegmentRequest(timeline, cursor);
  assert.equal(first.request.videoId, 'ep1');
  cursor = advanceSeriesFetchCursor(first.cursor, 4);
  assert.equal(cursor.localStart, 12);
  const blocked = planSeriesSegmentRequest(timeline, cursor);
  assert.equal(blocked.request, null);
  assert.equal(blocked.blockedUnlockIndex, 1);
  assert.equal(blocked.done, false);
  assert.deepEqual(blocked.cursor, { episodeIndex: 1, localStart: 0 });
  assert.equal(isSeriesFetchDone(timeline, cursor), false);
  // 从第 1 集起点拉取也不会越到未解锁的第 2 集
  const fromStart = planSeriesSegmentRequest(timeline, { episodeIndex: 0, localStart: 0 });
  assert.equal(fromStart.request.videoId, 'ep1');
  // 首集就未解锁：直接 block
  const firstLocked = buildSeriesTimeline(list.map((ep, i) => ({ ...ep, needUnlock: i === 0 })));
  const blockedStart = planSeriesSegmentRequest(firstLocked, { episodeIndex: 0, localStart: 0 });
  assert.equal(blockedStart.request, null);
  assert.equal(blockedStart.blockedUnlockIndex, 0);
  assert.equal(blockedStart.done, false);
});

test('planSeriesSegmentRequest 跳过 0 时长集、支持任意窗口与越界游标', () => {
  const timeline = buildSeriesTimeline([
    { videoId: 'z', index: 1, duration: 0 },
    { videoId: 'a', index: 2, duration: 6 },
    { videoId: 'b', index: 3, duration: 3 },
  ]);
  const plan = planSeriesSegmentRequest(timeline, { episodeIndex: 0, localStart: 0 }, 2.5);
  assert.equal(plan.request.videoId, 'a');
  assert.equal(plan.request.localStart, 0);
  assert.equal(plan.request.base, 0);
  assert.equal(plan.request.windowSec, 2.5);
  // 0 时长窗口回退默认窗口
  const fallback = planSeriesSegmentRequest(timeline, { episodeIndex: 1, localStart: 0 }, 0);
  assert.equal(fallback.request.windowSec, SERIES_SEGMENT_WINDOW_SEC);
  // 游标越界 → done
  const out = planSeriesSegmentRequest(timeline, { episodeIndex: 9, localStart: 0 });
  assert.equal(out.done, true);
  assert.equal(out.request, null);
  assert.equal(out.blockedUnlockIndex, null);
  // 负游标被夹回起点
  const negative = planSeriesSegmentRequest(timeline, { episodeIndex: -3, localStart: -8 });
  assert.equal(negative.request.videoId, 'a');
  assert.equal(negative.request.localStart, 0);
});

test('advanceSeriesFetchCursor 按窗口步进并保留三位小数', () => {
  assert.deepEqual(advanceSeriesFetchCursor({ episodeIndex: 1, localStart: 0 }, 4), {
    episodeIndex: 1, localStart: 4,
  });
  assert.deepEqual(advanceSeriesFetchCursor({ episodeIndex: 1, localStart: 0.1 }, 0.2), {
    episodeIndex: 1, localStart: 0.3,
  });
  assert.deepEqual(advanceSeriesFetchCursor({ episodeIndex: 1, localStart: 2 }, 0), {
    episodeIndex: 1, localStart: 6,
  });
  // 到达集尾后由 plan 自动切下一集，而非 advance 自己改集号
  const timeline = buildSeriesTimeline(episodes());
  const atEnd = advanceSeriesFetchCursor({ episodeIndex: 0, localStart: 8 }, 4);
  assert.deepEqual(atEnd, { episodeIndex: 0, localStart: 12 });
  const nextPlan = planSeriesSegmentRequest(timeline, atEnd);
  assert.equal(nextPlan.request.episodeIndex, 1);
  assert.equal(nextPlan.request.localStart, 0);
});

test('advanceSeriesFetchCursorTo 按后端实际窗口尾推进，避免关键帧稀疏时跳集', () => {
  // 后端关键帧在 0/12/24s：请求 [0,4) 返回 0..12s，游标必须推进到 12 而不是 4
  assert.deepEqual(advanceSeriesFetchCursorTo({ episodeIndex: 0, localStart: 0 }, 12, 4), {
    episodeIndex: 0, localStart: 12,
  });
  // 12.0007 这类毫秒舍入值保留三位小数
  assert.deepEqual(advanceSeriesFetchCursorTo({ episodeIndex: 0, localStart: 12 }, 24.0007, 4), {
    episodeIndex: 0, localStart: 24.001,
  });
  // 响应头缺失或异常时退回固定窗口步进
  assert.deepEqual(advanceSeriesFetchCursorTo({ episodeIndex: 0, localStart: 4 }, null, 4), {
    episodeIndex: 0, localStart: 8,
  });
  assert.deepEqual(advanceSeriesFetchCursorTo({ episodeIndex: 0, localStart: 4 }, Number.NaN, 4), {
    episodeIndex: 0, localStart: 8,
  });
  assert.deepEqual(advanceSeriesFetchCursorTo({ episodeIndex: 0, localStart: 4 }, 4, 4), {
    episodeIndex: 0, localStart: 8,
  });
});
