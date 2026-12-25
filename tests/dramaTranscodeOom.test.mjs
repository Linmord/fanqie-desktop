import assert from 'node:assert/strict';
import test from 'node:test';

import { ensureDramaOfflineH264 } from '../src/services/dramaTranscode.ts';

function installBrowserStubs(replies) {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const attempts = [];
  const uploads = [];

  class MockWorker {
    constructor(url) {
      this.url = url;
      this.onmessage = null;
      this.onerror = null;
      this.onmessageerror = null;
      this.terminated = false;
      this.index = attempts.length;
    }

    postMessage(message) {
      attempts.push({ index: this.index, message });
      const reply = replies[this.index];
      setTimeout(() => {
        if (this.terminated) return;
        this.onmessage?.({ data: { ...reply, id: message.id } });
      }, 0);
    }

    terminate() {
      this.terminated = true;
    }
  }

  const fakeFetch = async (url, init = {}) => {
    const textUrl = String(url);
    if ((init.method || 'GET').toUpperCase() === 'HEAD') {
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === 'x-drama-codec' ? 'vvc' : null) },
      };
    }
    if (textUrl.includes('/drama-cache/')) {
      uploads.push({ url: textUrl, bytes: init.body?.byteLength ?? 0 });
      return { ok: true, status: 200, text: async () => '' };
    }
    throw new Error(`unexpected fetch ${textUrl}`);
  };

  Object.defineProperty(globalThis, 'navigator', {
    value: { hardwareConcurrency: 16, deviceMemory: 8 },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Worker', {
    value: MockWorker,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'fetch', {
    value: fakeFetch,
    configurable: true,
    writable: true,
  });

  return {
    attempts,
    uploads,
    restore() {
      for (const [key, descriptor] of [
        ['navigator', originalNavigator],
        ['Worker', originalWorker],
        ['fetch', originalFetch],
      ]) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test('自动档离线整集转码 OOM：终止旧 worker 后降到 2 核重试一次', async () => {
  const stubs = installBrowserStubs([
    { type: 'error', id: 1, message: 'WASM 转码失败 (-48)' },
    { type: 'done', id: 2, buffer: new Uint8Array([1, 2, 3, 4]).buffer },
  ]);
  try {
    const progress = [];
    const result = await ensureDramaOfflineH264('ep1', '1080p', {
      corePreference: 'auto',
      onProgress: (percent) => progress.push(percent),
    });
    assert.deepEqual(result, { transcoded: true, codec: 'h264' });
    assert.equal(stubs.attempts.length, 2);
    assert.equal(stubs.attempts[0].message.cores, 8);
    assert.equal(stubs.attempts[0].message.decodeThreads, 4);
    assert.equal(stubs.attempts[0].message.encodeThreads, 4);
    assert.equal(stubs.attempts[0].message.type, 'transcode');
    assert.equal(stubs.attempts[1].message.cores, 2);
    assert.equal(stubs.attempts[1].message.decodeThreads, 1);
    assert.equal(stubs.attempts[1].message.encodeThreads, 1);
    assert.equal(stubs.uploads.length, 1);
    assert.equal(stubs.uploads[0].bytes, 4);
    assert.equal(progress[progress.length - 1], 100);
  } finally {
    stubs.restore();
  }
});

test('自动档 2 核重试仍 OOM：不循环重试，给出明确中文提示', async () => {
  const stubs = installBrowserStubs([
    { type: 'error', id: 1, message: 'WASM 转码失败 (-48)' },
    { type: 'error', id: 2, message: 'WASM 转码失败：设备内存不足，无法转码该 1080p VVC 分集 (-48)' },
  ]);
  try {
    await assert.rejects(
      ensureDramaOfflineH264('ep1', '1080p', { corePreference: 'auto' }),
      (error) => {
        assert.match(error.message, /设备内存不足，无法转码该 1080p VVC 分集/);
        assert.match(error.message, /可在设置中选节能档或下载较低清晰度/);
        return true;
      },
    );
    assert.equal(stubs.attempts.length, 2);
    assert.equal(stubs.attempts[1].message.cores, 2);
    assert.equal(stubs.uploads.length, 0);
  } finally {
    stubs.restore();
  }
});

test('自动档 OOM 识别 -542398533 并降档；非 OOM 错误不重试', async () => {
  const stubs = installBrowserStubs([
    { type: 'error', id: 1, message: 'WASM 转码失败 (-542398533)' },
    { type: 'done', id: 2, buffer: new Uint8Array([9]).buffer },
  ]);
  try {
    const result = await ensureDramaOfflineH264('ep2', '1080p', { corePreference: 'auto' });
    assert.equal(result.transcoded, true);
    assert.equal(stubs.attempts.length, 2);
    assert.equal(stubs.attempts[1].message.cores, 2);
  } finally {
    stubs.restore();
  }

  const networkStubs = installBrowserStubs([
    { type: 'error', id: 1, message: '源片源获取失败 (404)' },
  ]);
  try {
    await assert.rejects(
      ensureDramaOfflineH264('ep2', '1080p', { corePreference: 'auto' }),
      /源片源获取失败 \(404\)/,
    );
    assert.equal(networkStubs.attempts.length, 1);
    assert.equal(networkStubs.uploads.length, 0);
  } finally {
    networkStubs.restore();
  }
});

test('手动档 OOM：不自动降档重试，提示改自动/节能档', async () => {
  const stubs = installBrowserStubs([
    { type: 'error', id: 1, message: 'WASM 转码失败：设备内存不足，无法转码该 1080p VVC 分集 (-48)' },
  ]);
  try {
    await assert.rejects(
      ensureDramaOfflineH264('ep3', '1080p', { corePreference: '8' }),
      (error) => {
        assert.match(error.message, /手动 8 核/);
        assert.match(error.message, /自动或节能档/);
        return true;
      },
    );
    assert.equal(stubs.attempts.length, 1);
    assert.equal(stubs.attempts[0].message.cores, 8);
    assert.equal(stubs.uploads.length, 0);
  } finally {
    stubs.restore();
  }
});
