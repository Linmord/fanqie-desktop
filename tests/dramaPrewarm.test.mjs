import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DRAMA_PREWARM_DELAY_MS,
  DramaPrewarmScheduler,
  dramaPrewarmKey,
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

test('预热 key 随剧集与清晰度变化', () => {
  const a = resolveDramaPrewarmTarget(makeData(), 'series-1', '720p', '');
  const b = resolveDramaPrewarmTarget(makeData({ videoId: 'vid-2', index: 2 }), 'series-1', '720p', '');
  const c = resolveDramaPrewarmTarget(makeData(), 'series-1', '1080p', '');
  assert.notEqual(dramaPrewarmKey(a), dramaPrewarmKey(b));
  assert.notEqual(dramaPrewarmKey(a), dramaPrewarmKey(c));
  assert.equal(DRAMA_PREWARM_DELAY_MS, 1200);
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

test('预热失败后清掉去重 key，允许再次触发重试', async () => {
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
  assert.equal(errors, 1);
  assert.equal(scheduler.pendingKey, '');
  assert.equal(scheduler.schedule('k1', 1200, () => { calls += 1; }, () => { errors += 1; }), true);
  clock.tick(1200);
  assert.equal(calls, 2);
});
