import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FULLSCREEN_OVERLAY_SELECTORS,
  beginLocalFullscreenSession,
  createNativeFullscreenCoordinator,
  decideEscAction,
  exitAllLocalFullscreen,
  hasActiveLocalFullscreen,
  isVisibleOverlayBox,
  planFullscreenHotkey,
  registerPageEscapeController,
  resolveNativeFullscreenBaseline,
  shouldReleaseBorrowedNative,
  toggleNativeFullscreenViaBridge,
} from '../src/services/fullscreenFlow.ts';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('Esc 分层：浮层 > 元素全屏 > 本地全屏 > 原生全屏 > 无', () => {
  const base = { overlayOpen: false, documentFullscreen: false, localFullscreen: false, nativeFullscreen: false };
  assert.equal(decideEscAction(base), 'none');
  assert.equal(decideEscAction({ ...base, nativeFullscreen: true }), 'native');
  assert.equal(decideEscAction({ ...base, nativeFullscreen: true, localFullscreen: true }), 'local');
  assert.equal(decideEscAction({ ...base, nativeFullscreen: true, localFullscreen: true, documentFullscreen: true }), 'document');
  assert.equal(decideEscAction({
    overlayOpen: true,
    documentFullscreen: true,
    localFullscreen: true,
    nativeFullscreen: true,
  }), 'overlay');
});

test('只有真实占据布局的可见节点才算浮层打开（隐藏残留 Modal 不算）', () => {
  assert.equal(isVisibleOverlayBox({ display: 'none', visibility: 'visible', width: 1280, height: 800 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'hidden', width: 1280, height: 800 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'collapse', width: 1280, height: 800 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'visible', width: 0, height: 800 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'visible', width: 1280, height: 0 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'visible', width: Number.NaN, height: 800 }), false);
  assert.equal(isVisibleOverlayBox({ display: 'block', visibility: 'visible', width: 100, height: 50 }), true);
  // 关闭态的短剧播放器全屏不再作为「浮层」短路 Esc（交给本地全屏层处理），
  // 避免旧选择器 `.drama-player.fullscreen` 误伤单独原生全屏。
  assert.equal(FULLSCREEN_OVERLAY_SELECTORS.includes('.drama-player.fullscreen'), false);
});

test('播放器全屏与单独原生全屏切换策略：本地全屏激活时 F11/热区一次退全部', () => {
  assert.equal(planFullscreenHotkey(true), 'exit-local-and-native');
  assert.equal(planFullscreenHotkey(false), 'toggle-native');
});

test('全屏会话借用/归还：只在进入前原生未开时归还，已在本地全屏沿用最初基线', () => {
  const borrowed = beginLocalFullscreenSession(null, false);
  assert.deepEqual(borrowed, { nativeWasOn: false });
  assert.equal(shouldReleaseBorrowedNative(borrowed), true);

  const own = beginLocalFullscreenSession(null, true);
  assert.deepEqual(own, { nativeWasOn: true });
  assert.equal(shouldReleaseBorrowedNative(own), false);

  // 页内全屏 → 播放器全屏：已有会话不覆盖最初基线
  assert.equal(beginLocalFullscreenSession(borrowed, true), borrowed);
  assert.equal(beginLocalFullscreenSession(own, false), own);
  assert.equal(shouldReleaseBorrowedNative(null), false);
});

test('桥 toggle：新壳直接使用原子 toggle 返回值', async () => {
  const calls = [];
  const outcome = await toggleNativeFullscreenViaBridge({
    fullscreen: async (on) => { calls.push(['fullscreen', on]); return on; },
    isFullscreen: async () => { calls.push(['query']); return false; },
    toggle: async () => { calls.push(['toggle']); return true; },
  });
  assert.deepEqual(outcome, { state: true, strategy: 'bridge-toggle' });
  assert.deepEqual(calls, [['toggle']]);
});

test('桥 toggle：旧壳查询为 true 时退出，查询为 false 时进入', async () => {
  const exitCalls = [];
  const exited = await toggleNativeFullscreenViaBridge({
    fullscreen: async (on) => { exitCalls.push(on); return on; },
    isFullscreen: async () => true,
  });
  assert.deepEqual(exited, { state: false, strategy: 'bridge-set' });
  assert.deepEqual(exitCalls, [false]);

  const enterCalls = [];
  const entered = await toggleNativeFullscreenViaBridge({
    fullscreen: async (on) => { enterCalls.push(on); return on; },
    isFullscreen: async () => false,
  });
  assert.deepEqual(entered, { state: true, strategy: 'bridge-set' });
  assert.deepEqual(enterCalls, [true]);
});

test('桥异常时 F11：查询失败不再静默当 false 取反，而是明确退出而非重新进入', async () => {
  const calls = [];
  const outcome = await toggleNativeFullscreenViaBridge({
    fullscreen: async (on) => { calls.push(on); return on; },
    isFullscreen: async () => { throw new Error('binding lost'); },
  });
  assert.deepEqual(calls, [false]);
  assert.deepEqual(outcome, { state: false, strategy: 'bridge-fail-safe-exit' });

  // toggle 与查询都失败时也不能抛未处理异常，且绝不调用 fullscreen(true)
  const fallbackCalls = [];
  const degraded = await toggleNativeFullscreenViaBridge({
    fullscreen: async (on) => {
      fallbackCalls.push(on);
      if (on) throw new Error('should not re-enter');
      throw new Error('setter failed');
    },
    isFullscreen: async () => { throw new Error('query failed'); },
    toggle: async () => { throw new Error('toggle failed'); },
  });
  assert.deepEqual(fallbackCalls, [false]);
  assert.deepEqual(degraded, { state: null, strategy: 'bridge-fail-safe-exit' });
});

test('页面协调器：本地全屏激活时一次退出本地+原生；未激活时返回 false 交 App 切原生', () => {
  let active = true;
  let exitAllCount = 0;
  let escapeHandled = false;
  const unregister = registerPageEscapeController({
    handleEscape: () => escapeHandled,
    isLocalFullscreen: () => active,
    exitAllFullscreen: () => { exitAllCount += 1; },
  });
  try {
    assert.equal(hasActiveLocalFullscreen(), true);
    assert.equal(exitAllLocalFullscreen(), true);
    assert.equal(exitAllCount, 1);

    active = false;
    assert.equal(hasActiveLocalFullscreen(), false);
    assert.equal(exitAllLocalFullscreen(), false);
    assert.equal(exitAllCount, 1);

    escapeHandled = true;
    assert.equal(exitAllLocalFullscreen(), false);
  } finally {
    unregister();
  }
  assert.equal(hasActiveLocalFullscreen(), false);
  assert.equal(exitAllLocalFullscreen(), false);
});

test('原生全屏桥串行化：在途 exit 不覆盖快速 enter，会话基线不误记为用户原生全屏', async () => {
  const calls = [];
  const pending = [];
  const coordinator = createNativeFullscreenCoordinator({
    setFullScreen: (on) => {
      calls.push(on);
      const gate = deferred();
      pending.push(gate);
      return gate.promise;
    },
    isFullScreen: async () => false,
  });
  coordinator.observeNative(false);

  const entered1 = coordinator.request(true);
  await tick();
  assert.deepEqual(calls, [true]);
  pending[0].resolve(true);
  await entered1;
  coordinator.observeNative(true);

  const exited = coordinator.request(false);
  await tick();
  assert.deepEqual(calls, [true, false]);
  // exit 的 setFullScreen(false) 仍在途时快速再进；native 事件也还没落到 false
  const baseline = resolveNativeFullscreenBaseline(coordinator.confirmed(), coordinator.pendingDesired());
  assert.equal(baseline, false, '仍由本页归还中的原生全屏不算用户原本开着');
  const session = beginLocalFullscreenSession(null, baseline);
  assert.equal(shouldReleaseBorrowedNative(session), true);
  const entered2 = coordinator.request(true);
  await tick();
  assert.deepEqual(calls, [true, false], 'enter 必须等待在途 exit 完成');

  pending[1].resolve(false);
  await tick();
  // 上一次 exit 返回后发现期望已变为 true，立即校正而不是让原生全屏停在关闭态
  assert.deepEqual(calls, [true, false, true]);
  pending[2].resolve(true);
  await Promise.all([exited, entered2]);
  assert.equal(coordinator.confirmed(), true);
  assert.equal(coordinator.pendingDesired(), null);
  assert.equal(shouldReleaseBorrowedNative(session), true);
});

test('原生全屏桥串行化：在途 enter 不覆盖快速 exit，且不死锁', async () => {
  const calls = [];
  const pending = [];
  const coordinator = createNativeFullscreenCoordinator({
    setFullScreen: (on) => {
      calls.push(on);
      const gate = deferred();
      pending.push(gate);
      return gate.promise;
    },
    isFullScreen: async () => false,
  });
  coordinator.observeNative(false);

  const entered = coordinator.request(true);
  await tick();
  assert.deepEqual(calls, [true]);
  const exited = coordinator.request(false);
  pending[0].resolve(true);
  await tick();
  assert.deepEqual(calls, [true, false]);
  pending[1].resolve(false);
  await Promise.all([entered, exited]);
  assert.equal(coordinator.confirmed(), false);
  assert.equal(coordinator.pendingDesired(), null);
});

test('原生全屏桥：toggle 与在途设置串行，已确认同态不重复调用，用户原生全屏保留', async () => {
  const calls = [];
  const pending = [];
  const coordinator = createNativeFullscreenCoordinator({
    setFullScreen: (on) => {
      calls.push(on);
      const gate = deferred();
      pending.push(gate);
      return gate.promise;
    },
    isFullScreen: async () => true,
  });
  coordinator.observeNative(true);
  await coordinator.request(true);
  assert.deepEqual(calls, [], '已确认原生全屏时 enter 不重复调桥');
  const userSession = beginLocalFullscreenSession(
    null,
    resolveNativeFullscreenBaseline(coordinator.confirmed(), coordinator.pendingDesired()),
  );
  assert.equal(shouldReleaseBorrowedNative(userSession), false, '用户自己开的 F11 不该被归还');

  const toggled = coordinator.toggle();
  await tick();
  assert.deepEqual(calls, [false]);
  const reentered = coordinator.request(true);
  pending[0].resolve(false);
  await tick();
  // toggle 返回后发现期望已变回 true，立刻补回 enter
  assert.deepEqual(calls, [false, true]);
  pending[1].resolve(true);
  await Promise.all([toggled, reentered]);
  assert.equal(coordinator.confirmed(), true);
  assert.equal(coordinator.pendingDesired(), null);

  // 桥失败也不阻塞后续请求
  let shouldFail = true;
  const retryCoordinator = createNativeFullscreenCoordinator({
    setFullScreen: async (on) => {
      calls.push(['retry', on]);
      if (shouldFail) {
        shouldFail = false;
        throw new Error('bridge lost');
      }
    },
    isFullScreen: async () => false,
  });
  await retryCoordinator.request(true);
  assert.equal(retryCoordinator.pendingDesired(), null);
  await retryCoordinator.request(false);
  assert.deepEqual(calls.slice(-2), [['retry', true], ['retry', false]]);
});

test('协调器只按桥返回的真实布尔状态更新 applied：返回 false/抛错不假装已应用', async () => {
  const calls = [];
  let nextResult = false;
  const coordinator = createNativeFullscreenCoordinator({
    setFullScreen: async (on) => {
      calls.push(on);
      if (nextResult === 'throw') throw new Error('bridge rejected');
      return typeof nextResult === 'boolean' ? nextResult : undefined;
    },
    isFullScreen: async () => false,
  });
  coordinator.observeNative(false);

  await coordinator.request(true);
  assert.deepEqual(calls, [true]);
  assert.equal(coordinator.confirmed(), false, '桥报告 false 时不能把 applied 记成 true');
  assert.equal(coordinator.pendingDesired(), null);
  assert.equal(resolveNativeFullscreenBaseline(coordinator.confirmed(), coordinator.pendingDesired()), false);

  nextResult = 'throw';
  await coordinator.request(true);
  assert.deepEqual(calls, [true, true], '上次未生效时同目标请求必须重试');
  assert.equal(coordinator.confirmed(), false);

  nextResult = true;
  await coordinator.request(true);
  assert.deepEqual(calls, [true, true, true]);
  assert.equal(coordinator.confirmed(), true);
  assert.equal(resolveNativeFullscreenBaseline(coordinator.confirmed(), coordinator.pendingDesired()), true);
});

test('initial applied=null 且壳实际已全屏：toggle 走权威查询/原子结果，不猜 false 误发 setFullScreen(true)', async () => {
  const calls = [];
  const queryCoordinator = createNativeFullscreenCoordinator({
    setFullScreen: async (on) => {
      calls.push(['set', on]);
      return on;
    },
    isFullScreen: async () => true,
  });
  // 基线未 resolve（applied === null），壳实际已全屏
  assert.equal(queryCoordinator.confirmed(), null);
  await queryCoordinator.toggle();
  assert.deepEqual(calls, [['set', false]], '应直接退出已开启的原生全屏，而不是误发 true');
  assert.equal(queryCoordinator.confirmed(), false);

  const atomicCalls = [];
  const atomicCoordinator = createNativeFullscreenCoordinator({
    setFullScreen: async (on) => {
      atomicCalls.push(['set', on]);
      return on;
    },
    isFullScreen: async () => true,
    toggleFullScreen: async () => {
      atomicCalls.push(['toggle']);
      return false;
    },
  });
  await atomicCoordinator.toggle();
  assert.deepEqual(atomicCalls, [['toggle']], '原子 toggle 已返回权威结果，无需再猜方向调 setFullScreen');
  assert.equal(atomicCoordinator.confirmed(), false);

  // 原子 toggle 在途时若被新 request 覆盖，await 后按最新期望校正
  const gate = deferred();
  const raceCalls = [];
  const raceCoordinator = createNativeFullscreenCoordinator({
    setFullScreen: async (on) => {
      raceCalls.push(['set', on]);
      return on;
    },
    isFullScreen: async () => true,
    toggleFullScreen: () => {
      raceCalls.push(['toggle']);
      return gate.promise;
    },
  });
  const toggled = raceCoordinator.toggle();
  await tick();
  const requested = raceCoordinator.request(true);
  gate.resolve(false);
  await Promise.all([toggled, requested]);
  assert.deepEqual(raceCalls, [['toggle'], ['set', true]], '原子切换结果落后于新期望时补回 enter');
  assert.equal(raceCoordinator.confirmed(), true);
});
