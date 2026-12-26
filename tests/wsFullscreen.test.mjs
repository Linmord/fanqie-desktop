import assert from 'node:assert/strict';
import test from 'node:test';

import { ws } from '../src/services/ws.ts';

function installShell(shell) {
  globalThis.window = { __FANQIE_SHELL__: shell };
}

test('ws.setFullScreen 返回桥确认的实际布尔状态，并同步 lastNativeFullscreen', async () => {
  const calls = [];
  installShell({
    fullscreen: async (on) => {
      calls.push(['fullscreen', on]);
      return on;
    },
    // 查询故意失败，让 isFullScreen() 走 lastNativeFullscreen 兜底以验证同步
    isFullscreen: async () => { throw new Error('query unavailable'); },
    toggle: async () => true,
  });
  try {
    assert.equal(await ws.setFullScreen(true), true);
    assert.deepEqual(calls, [['fullscreen', true]]);
    assert.equal(await ws.isFullScreen(), true, 'lastNativeFullscreen 应同步为桥返回值');

    assert.equal(await ws.setFullScreen(false), false);
    assert.deepEqual(calls, [['fullscreen', true], ['fullscreen', false]]);
    assert.equal(await ws.isFullScreen(), false);
  } finally {
    delete globalThis.window;
  }
});

test('ws.setFullScreen 拒绝/抛错不假装已应用，保留上次确认状态', async () => {
  let mode = 'refuse';
  installShell({
    fullscreen: async () => {
      if (mode === 'refuse') return false;
      throw new Error('bridge lost');
    },
    isFullscreen: async () => { throw new Error('query unavailable'); },
  });
  try {
    assert.equal(await ws.setFullScreen(true), false, '桥报告未生效时返回 false');
    assert.equal(await ws.isFullScreen(), false);

    mode = 'throw';
    await assert.rejects(() => ws.setFullScreen(true), /bridge lost/);
    assert.equal(await ws.isFullScreen(), false, '桥抛错不能改写已确认状态');
  } finally {
    delete globalThis.window;
  }
});

test('ws.setFullScreen 桥未返回布尔时以权威查询为准，不把目标值当结果', async () => {
  installShell({
    fullscreen: async () => undefined,
    isFullscreen: async () => true,
  });
  try {
    assert.equal(await ws.setFullScreen(false), true);
    assert.equal(await ws.isFullScreen(), true);
  } finally {
    delete globalThis.window;
  }
});

test('ws.toggleFullScreen 返回桥 toggle 的权威状态并同步兜底', async () => {
  installShell({
    fullscreen: async (on) => on,
    isFullscreen: async () => { throw new Error('query unavailable'); },
    toggle: async () => true,
  });
  try {
    assert.equal(await ws.toggleFullScreen(), true);
    assert.equal(await ws.isFullScreen(), true);
  } finally {
    delete globalThis.window;
  }
});
