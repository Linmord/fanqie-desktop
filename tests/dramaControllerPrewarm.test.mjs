import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * 真实 DramaMediaController + NativeVideoPlayer（经 esbuild 编译 src/services/dramaMedia.ts）
 * 在最小 DOM/video 模拟环境里跑接管回归，覆盖旧轮询取消、首帧就绪门槛与资源释放隔离。
 */

const STUB_PLUGIN = {
  name: 'drama-media-test-stubs',
  setup(builder) {
    builder.onResolve({ filter: /^\.\/playbackPrefs$/ }, () => ({ path: 'playbackPrefs', namespace: 'stub' }));
    builder.onResolve({ filter: /^\.\/dramaTranscode$/ }, () => ({ path: 'dramaTranscode', namespace: 'stub' }));
    builder.onResolve({ filter: /^\.\/dramaQuality$/ }, () => ({ path: 'dramaQuality', namespace: 'stub' }));
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
      if (args.path === 'playbackPrefs') {
        return {
          loader: 'js',
          contents: [
            'export function readDramaPlayerPrefs() { return { rate: 1, volume: 1, muted: false, ratio: "contain" }; }',
            'export function resolveCurrentDramaTranscodePlan() { return { effectiveCores: 4, decode: 2, encode: 2 }; }',
          ].join('\n'),
        };
      }
      if (args.path === 'dramaTranscode') {
        return {
          loader: 'js',
          contents: [
            'export function needsDramaH264Transcode() { return false; }',
            'export function nativeHevcPlaybackSupported() { return true; }',
          ].join('\n'),
        };
      }
      return {
        loader: 'js',
        contents: 'export function withDramaAuthToken(url) { return String(url); }',
      };
    });
  },
};

const tempDir = await mkdtemp(path.join(os.tmpdir(), 'drama-media-test-'));
const outfile = path.join(tempDir, 'dramaMedia.mjs');
await build({
  entryPoints: [path.resolve('src/services/dramaMedia.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  outfile,
  plugins: [STUB_PLUGIN],
  logLevel: 'silent',
});
const mediaModule = await import(pathToFileURL(outfile).href);
const { DramaMediaController } = mediaModule;

test.after(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

class FakeClassList {
  constructor() {
    this.items = new Set();
  }
  add(...names) {
    for (const name of names) this.items.add(name);
  }
  remove(...names) {
    for (const name of names) this.items.delete(name);
  }
  contains(name) {
    return this.items.has(name);
  }
}

class FakeVideo {
  constructor() {
    this.tagName = 'VIDEO';
    this.className = '';
    this.style = {};
    this.classList = new FakeClassList();
    this.paused = true;
    this.muted = false;
    this.volume = 1;
    this.currentTime = 0;
    this.duration = 60;
    this.readyState = 0;
    this.videoWidth = 1920;
    this.videoHeight = 1080;
    this.error = null;
    this.src = '';
    this.parentElement = null;
    this.playbackRate = 1;
    this.defaultPlaybackRate = 1;
    this.ended = false;
    this.playsInline = false;
    this.preload = '';
    this.controls = false;
    this.disablePictureInPicture = false;
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.removed = false;
    this.listeners = new Map();
  }
  addEventListener(type, listener, options = {}) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    const wrapped = options.once
      ? (event) => {
          this.removeEventListener(type, wrapped);
          listener(event);
        }
      : listener;
    this.listeners.get(type).add(wrapped);
    if (options.signal) {
      if (options.signal.aborted) {
        this.listeners.get(type).delete(wrapped);
      } else {
        options.signal.addEventListener('abort', () => this.listeners.get(type)?.delete(wrapped), { once: true });
      }
    }
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  emit(type) {
    for (const listener of [...(this.listeners.get(type) || [])]) listener({ type, target: this });
  }
  play() {
    this.playCalls += 1;
    if (this.paused) {
      this.paused = false;
      this.emit('play');
      this.emit('playing');
    }
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls += 1;
    if (!this.paused) {
      this.paused = true;
      this.emit('pause');
    }
  }
  load() {
    if (this.src) {
      // 模拟浏览器只预载到 metadata（readyState=1）：首帧数据仍需等待，暴露 P1-2。
      this.readyState = 1;
      this.emit('loadedmetadata');
    } else {
      this.readyState = 0;
    }
  }
  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
  remove() {
    this.removed = true;
    this.parentElement = null;
  }
}

function setupEnvironment() {
  const createdVideos = [];
  const workerCalls = [];
  const fetchCalls = [];
  globalThis.window = {
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    setInterval: (...args) => setInterval(...args),
    clearInterval: (...args) => clearInterval(...args),
    location: { href: 'http://localhost/' },
  };
  globalThis.document = {
    pictureInPictureElement: null,
    createElement(tag) {
      if (tag === 'video') {
        const video = new FakeVideo();
        createdVideos.push(video);
        return video;
      }
      return {};
    },
  };
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), method: init?.method || 'GET' });
    return {
      ok: true,
      status: 200,
      headers: { get: (name) => (name.toLowerCase() === 'x-drama-codec' ? 'avc1' : null) },
    };
  };
  globalThis.Worker = class FakeWorker {
    constructor() {
      workerCalls.push('worker');
    }
    postMessage() {}
    terminate() {}
  };
  return { createdVideos, workerCalls, fetchCalls };
}

const flush = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const streamUrl = (id) => `http://localhost/drama-stream/${id}?q=1080p&hevc=1`;

test('接管仍在预热的 native job 要等 readyState>=2 才 markCanPlay，且旧轮询取消后不暂停新播放', async () => {
  const env = setupEnvironment();
  const controller = new DramaMediaController();
  let canPlayCount = 0;
  let playCount = 0;
  let prewarmReady = [];
  controller.setHandlers({
    onCanPlay: () => { canPlayCount += 1; },
    onPlay: () => { playCount += 1; },
    onPrewarmReady: (source) => prewarmReady.push(source),
  });
  controller.setSource(streamUrl('ep1'));
  assert.equal(controller.prewarm(streamUrl('ep2')), true);
  await flush(30);

  // 预热 load() 已拿到 metadata（readyState=1），但 watcher 还没拿到可渲染首帧。
  assert.equal(env.createdVideos.length, 1);
  const video = env.createdVideos[0];
  assert.equal(video.readyState, 1);
  assert.equal(controller.getPrewarmState()?.ready, false);
  assert.equal(env.fetchCalls.length, 1);

  // 预热未就绪就切集接管：不能提前 markCanPlay，也不能重复 HEAD。
  controller.setSource(streamUrl('ep2'));
  controller.load();
  controller.play();
  await flush(40);
  assert.equal(canPlayCount, 0, 'readyState=1 时不得提前 markCanPlay/清 preparing');
  assert.equal(playCount, 0, '接管未就绪前不得起播');
  assert.equal(controller.getPrewarmState(), null);
  assert.equal(env.fetchCalls.length, 1, '接管预热播放器不得重新 HEAD');
  video.currentTime = 0.4; // 模拟预热静音自播推进了一点

  video.readyState = 2; // 首帧数据到位，仅靠 watcher 轮询发现
  await flush(180);
  assert.equal(canPlayCount, 1);
  assert.equal(playCount, 1);
  assert.equal(video.paused, false, '接管后应正常起播');
  assert.equal(video.muted, false, '接管后必须恢复音频');
  assert.equal(video.currentTime, 0, '接管后应回到 0 秒');
  assert.equal(env.fetchCalls.length, 1);

  // 旧实现里旧 watcher 下一 tick 会以 AbortError 收尾并 pause()，冻结已在播放的新画面；
  // 多等几个 80ms 轮询周期确认不会再被暂停。
  const pausesAtPlay = video.pauseCalls;
  await flush(260);
  assert.equal(video.paused, false);
  assert.equal(video.pauseCalls, pausesAtPlay);
  assert.equal(canPlayCount, 1);
  assert.equal(playCount, 1);
  assert.deepEqual(prewarmReady, []);
  controller.unload();
});

test('clearPrewarm 取消轮询不触发就绪/错误回调，也不影响随后新目标独立预热', async () => {
  const env = setupEnvironment();
  const controller = new DramaMediaController();
  const ready = [];
  const errors = [];
  controller.setHandlers({
    onPrewarmReady: (source) => ready.push(source),
    onPrewarmError: (source) => errors.push(source),
  });
  controller.setSource(streamUrl('ep1'));
  controller.prewarm(streamUrl('ep2'));
  await flush(30);
  const oldVideo = env.createdVideos[0];
  assert.equal(controller.getPrewarmState()?.source, streamUrl('ep2'));

  controller.clearPrewarm();
  assert.equal(controller.getPrewarmState(), null);
  assert.equal(oldVideo.removed, true);
  oldVideo.readyState = 2;
  await flush(220);
  assert.deepEqual(ready, []);
  assert.deepEqual(errors, []);

  controller.prewarm(streamUrl('ep3'));
  await flush(30);
  const newVideo = env.createdVideos.at(-1);
  assert.notEqual(newVideo, oldVideo);
  newVideo.readyState = 2;
  await flush(180);
  assert.deepEqual(ready, [streamUrl('ep3')]);
  assert.deepEqual(errors, []);
  controller.unload();
});

test('接管未就绪预热后在就绪前 unload 会取消 watcher，不提前 markCanPlay/起播/报错', async () => {
  const env = setupEnvironment();
  const controller = new DramaMediaController();
  let canPlayCount = 0;
  let playCount = 0;
  let errorCount = 0;
  controller.setHandlers({
    onCanPlay: () => { canPlayCount += 1; },
    onPlay: () => { playCount += 1; },
    onError: () => { errorCount += 1; },
  });
  controller.setSource(streamUrl('ep1'));
  controller.prewarm(streamUrl('ep2'));
  await flush(30);
  const video = env.createdVideos[0];
  controller.setSource(streamUrl('ep2'));
  controller.load();
  controller.play();
  await flush(30);
  controller.unload();
  video.readyState = 2;
  await flush(220);
  assert.equal(canPlayCount, 0);
  assert.equal(playCount, 0);
  assert.equal(errorCount, 0);
  assert.equal(controller.getPrewarmState(), null);
});

test('prewarmMode 下 video error 禁止兜底整集转码（不创建 Worker），只走预热失败重试', async () => {
  const env = setupEnvironment();
  const controller = new DramaMediaController();
  const errors = [];
  controller.setHandlers({ onPrewarmError: (source) => errors.push(source) });
  controller.setSource(streamUrl('ep1'));
  controller.prewarm(streamUrl('ep2'));
  await flush(30);
  const video = env.createdVideos[0];
  assert.equal(env.workerCalls.length, 0);

  video.error = { code: 2 };
  video.emit('error');
  await flush(40);
  assert.equal(env.workerCalls.length, 0, '后台预热错误不得启动整集转码 Worker');
  const state = controller.getPrewarmState();
  assert.equal(state?.failed, true);
  assert.equal(state?.attempts, 1);
  assert.deepEqual(errors, [], '第一次失败应先进入有限退避重试而非直接放弃');

  controller.clearPrewarm();
  await flush(80);
  assert.deepEqual(errors, []);
  assert.equal(env.workerCalls.length, 0);
});
