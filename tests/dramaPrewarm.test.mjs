import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DRAMA_PREWARM_DELAY_MS,
  DRAMA_PREWARM_RETRY_DELAYS_MS,
  DramaPrewarmScheduler,
  dramaPrewarmKey,
  resolveDramaNextPrewarmEpisode,
  resolveDramaPrewarmTarget,
} from '../src/services/dramaPrewarm.ts';

function makeData(overrides = {}) {
  return {
    seriesId: 'series-1',
    videoId: 'vid-1',
    index: 1,
    episodes: [
      { videoId: 'vid-1', index: 1, needUnlock: false },
      { videoId: 'vid-2', index: 2, needUnlock: false },
      { videoId: 'vid-3', index: 3, needUnlock: false },
    ],
    ...overrides,
  };
}

function createClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    timers,
    setTimeout(fn, ms) {
      seq += 1;
      timers.set(seq, { fn, at: now + ms });
      return seq;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    tick(ms) {
      now += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.fn();
      }
    },
  };
}

test('普通分集预热请求当前集，让后端 warmDrama 预热下一集而不是跳过下一集', () => {
  const data = makeData();
  const target = resolveDramaPrewarmTarget(data, 'series-1', '720p', '');
  // 关键：不能传 vid-2（后端只会预热 vid-3/vid-4，vid-2 本身拿不到预热）
  assert.deepEqual(target, {
    seriesId: 'series-1',
    videoId: 'vid-1',
    quality: '720p',
  });
});

test('本季最后一集改预热下一季；没有下一季或无数据时不发请求', () => {
  const last = makeData({ videoId: 'vid-3', index: 3 });
  assert.deepEqual(resolveDramaPrewarmTarget(last, 'series-1', '1080p', 'series-2'), {
    seriesId: 'series-2',
    videoId: '',
    quality: '1080p',
  });
  assert.equal(resolveDramaPrewarmTarget(last, 'series-1', '1080p', ''), null);
  assert.equal(resolveDramaPrewarmTarget(last, 'series-1', '1080p', 'series-1'), null);
  assert.equal(resolveDramaPrewarmTarget(null, 'series-1', '1080p', 'series-2'), null);
});

test('后续集全部锁定时不预热本季（避免无效预热）', () => {
  const data = makeData({
    episodes: [
      { videoId: 'vid-1', index: 1, needUnlock: false },
      { videoId: 'vid-2', index: 2, needUnlock: true },
      { videoId: 'vid-3', index: 3, needUnlock: true },
    ],
  });
  assert.equal(resolveDramaPrewarmTarget(data, 'series-1', '720p', ''), null);
  assert.deepEqual(resolveDramaPrewarmTarget(data, 'series-1', '720p', 'series-2'), {
    seriesId: 'series-2',
    videoId: '',
    quality: '720p',
  });
});

test('预热 key 随剧集、清晰度与浏览器来源 URL 变化', () => {
  const a = resolveDramaPrewarmTarget(makeData(), 'series-1', '720p', '');
  const b = resolveDramaPrewarmTarget(makeData({ videoId: 'vid-2', index: 2 }), 'series-1', '720p', '');
  const c = resolveDramaPrewarmTarget(makeData(), 'series-1', '1080p', '');
  assert.notEqual(dramaPrewarmKey(a), dramaPrewarmKey(b));
  assert.notEqual(dramaPrewarmKey(a), dramaPrewarmKey(c));
  // 同一当前集下 online/解锁/源 URL 变化时浏览器预建来源变化，key 必须变化才能补跑
  const src1 = dramaPrewarmKey(a, '/drama-stream/vid-2?q=720p&hevc=0');
  const src2 = dramaPrewarmKey(a, '/drama-stream/vid-2?q=720p&hevc=1');
  assert.notEqual(src1, src2);
  assert.equal(dramaPrewarmKey(a, '/drama-stream/vid-2?q=720p&hevc=0'), src1);
  assert.notEqual(dramaPrewarmKey(a), src1);
  assert.equal(DRAMA_PREWARM_DELAY_MS, 1200);
});

test('同一当前集下浏览器源 URL 变化会触发新一次调度，不被旧 key 去重', () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  const a = resolveDramaPrewarmTarget(makeData(), 'series-1', '720p', '');
  const runs = [];
  const src1 = '/drama-stream/vid-2?q=720p&hevc=0';
  const src2 = '/drama-stream/vid-2?q=720p&hevc=1';
  assert.equal(scheduler.schedule(dramaPrewarmKey(a, src1), 1200, () => { runs.push(src1); }), true);
  assert.equal(scheduler.schedule(dramaPrewarmKey(a, src1), 1200, () => { runs.push(src1); }), false);
  assert.equal(scheduler.schedule(dramaPrewarmKey(a, src2), 1200, () => { runs.push(src2); }), true);
  clock.tick(1200);
  assert.deepEqual(runs, [src2]);
});

test('调度器延迟触发且同一集重复调用不重复预热', () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  let calls = 0;
  const run = () => { calls += 1; };
  assert.equal(scheduler.schedule('k1', 1200, run), true);
  assert.equal(scheduler.schedule('k1', 1200, run), false);
  clock.tick(1199);
  assert.equal(calls, 0);
  clock.tick(1);
  assert.equal(calls, 1);
  assert.equal(scheduler.schedule('k1', 1200, run), false);
  assert.equal(calls, 1);
});

test('切集 reset 会取消旧定时器，换集后可正常预热且旧回调不再执行', () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  const ran = [];
  scheduler.schedule('ep1', 1200, () => { ran.push('ep1'); });
  scheduler.reset();
  clock.tick(2000);
  assert.deepEqual(ran, []);
  scheduler.schedule('ep2', 1200, () => { ran.push('ep2'); });
  clock.tick(1200);
  assert.deepEqual(ran, ['ep2']);
});

test('下一集目标只认紧邻且未上锁的分集，切集后目标随当前集移动', () => {
  assert.equal(resolveDramaNextPrewarmEpisode(makeData())?.videoId, 'vid-2');
  assert.equal(resolveDramaNextPrewarmEpisode(makeData({ videoId: 'vid-2', index: 2 }))?.videoId, 'vid-3');
  assert.equal(resolveDramaNextPrewarmEpisode(makeData({ videoId: 'vid-3', index: 3 })), null);
  assert.equal(resolveDramaNextPrewarmEpisode(null), null);
  assert.equal(resolveDramaNextPrewarmEpisode(makeData({ videoId: 'missing', index: 9 })), null);
  const locked = makeData({
    episodes: [
      { videoId: 'vid-1', index: 1, needUnlock: false },
      { videoId: 'vid-2', index: 2, needUnlock: true },
      { videoId: 'vid-3', index: 3, needUnlock: false },
    ],
  });
  assert.equal(resolveDramaNextPrewarmEpisode(locked), null);
  const duplicated = makeData({
    episodes: [
      { videoId: 'vid-1', index: 1, needUnlock: false },
      { videoId: 'vid-1', index: 2, needUnlock: false },
    ],
  });
  assert.equal(resolveDramaNextPrewarmEpisode(duplicated), null);
});

test('预热失败按 2s/5s 有限退避重试，成功一次就停止重试并保留 key', async () => {
  assert.deepEqual([...DRAMA_PREWARM_RETRY_DELAYS_MS], [2000, 5000]);
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  let calls = 0;
  let errors = 0;
  const run = () => {
    calls += 1;
    if (calls === 1) return Promise.reject(new Error('network'));
    return Promise.resolve('ok');
  };
  assert.equal(scheduler.schedule('k1', 1200, run, () => { errors += 1; }), true);
  clock.tick(1200);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, 'k1');
  assert.equal(scheduler.schedule('k1', 1200, run, () => { errors += 1; }), false);

  // 第一次失败后等 2s 重试
  clock.tick(1999);
  assert.equal(calls, 1);
  clock.tick(1);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, 'k1');

  // 已成功：再等 5s 也不会重复执行/重试
  clock.tick(5000);
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, 'k1');
  assert.equal(scheduler.schedule('k1', 1200, run, () => { errors += 1; }), false);
});

test('连续失败 3 次后不再重试，只回调一次 onError 并清掉去重 key', async () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  let calls = 0;
  let errors = 0;
  const failing = () => {
    calls += 1;
    return Promise.reject(new Error('network'));
  };
  scheduler.schedule('k1', 1200, failing, () => { errors += 1; });
  clock.tick(1200);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 1);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, 'k1');

  clock.tick(2000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 2);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, 'k1');

  clock.tick(5000);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 3);
  assert.equal(errors, 1);
  assert.equal(scheduler.pendingKey, '');

  // 重试耗尽后清掉 key，允许之后重新触发一次新的预热
  clock.tick(12000);
  await Promise.resolve();
  assert.equal(calls, 3);
  assert.equal(errors, 1);
  assert.equal(scheduler.schedule('k1', 1200, () => { calls += 1; }, () => { errors += 1; }), true);
  clock.tick(1200);
  assert.equal(calls, 4);
});

test('切集/离开 reset 会取消退避重试，旧集失败不会再执行或串台', async () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  const ran = [];
  let errors = 0;
  scheduler.schedule('ep1', 1200, () => {
    ran.push('ep1');
    return Promise.reject(new Error('network'));
  }, () => { errors += 1; });
  clock.tick(1200);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(ran, ['ep1']);
  assert.equal(scheduler.pendingKey, 'ep1');

  // 第一次失败后进入 2s 退避；此时切集 reset
  scheduler.reset();
  clock.tick(20000);
  await Promise.resolve();
  assert.deepEqual(ran, ['ep1']);
  assert.equal(errors, 0);
  assert.equal(scheduler.pendingKey, '');

  // 新集正常排程，不会被旧集回调影响
  scheduler.schedule('ep2', 1200, () => { ran.push('ep2'); }, () => { errors += 1; });
  clock.tick(1200);
  assert.deepEqual(ran, ['ep1', 'ep2']);
});

test('旧 key 迟到失败不会清掉新 key 或触发新 key 的重试', async () => {
  const clock = createClock();
  const scheduler = new DramaPrewarmScheduler(clock);
  let rejectOld;
  const oldRun = () => new Promise((_, reject) => { rejectOld = reject; });
  const ran = [];
  scheduler.schedule('ep1', 1200, oldRun, () => { ran.push('old-error'); });
  clock.tick(1200);
  // 未等旧请求结束就切到新集
  scheduler.reset();
  scheduler.schedule('ep2', 1200, () => { ran.push('ep2'); }, () => { ran.push('ep2-error'); });
  rejectOld(new Error('late'));
  await Promise.resolve();
  await Promise.resolve();
  clock.tick(20000);
  assert.deepEqual(ran, ['ep2']);
  assert.equal(scheduler.pendingKey, 'ep2');
});
