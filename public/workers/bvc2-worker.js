import createBvc2Core from '/wasm/bvc2/bvc2-core.js';

let corePromise = null;
let coreLimit = null;

function normalizeCoreLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.max(1, Math.min(16, Math.floor(n)));
}

/**
 * 必须在创建 WASM 核心 / PThread 池之前调用：bvc2-core.js 的 PThread 池与
 * FFmpeg av_cpu_count()（VVC nb_fcs=min(cpu,16)）都会读取 hardwareConcurrency。
 * 一个 worker 内 core 只能以首次设定的核数初始化；设置变化由前端新建 worker。
 */
function applyCoreLimit(raw) {
  const limit = normalizeCoreLimit(raw);
  if (limit === null) return null;
  if (coreLimit !== null && coreLimit !== limit) {
    throw new Error('转码核心数设置已变更，请重新开始转码');
  }
  if (coreLimit === null) {
    coreLimit = limit;
    try {
      Object.defineProperty(globalThis.navigator, 'hardwareConcurrency', {
        configurable: true,
        enumerable: true,
        get: () => limit,
      });
    } catch {
      try {
        globalThis.navigator.hardwareConcurrency = limit;
      } catch {
        /* ignore */
      }
    }
  }
  return coreLimit;
}

const EMPTY_BYTES = new Uint8Array(0);

/**
 * Emscripten 在 pthread 中触发共享内存增长时，主 worker 线程缓存的 HEAPU8 不会自动刷新；
 * 流式路径在 pump / _malloc 等可能触发内存增长的操作后直接读写 HEAPU8，
 * 需借助 ccall 的数组参数转换调用 Emscripten 生成的 growMemViews()，
 * 同步到最新 buffer 后再检查长度、拷贝或读取。
 */
function syncHeapViews(core) {
  try {
    core.ccall('bvc2_stream_duration', 'number', ['array'], [EMPTY_BYTES]);
  } catch {
    /* ignore */
  }
}

function getCore() {
  if (!corePromise) {
    corePromise = createBvc2Core({
      printErr: (text) => {
        const message = String(text || '').trim();
        if (message) self.postMessage({ type: 'log', message });
      },
    });
  }
  return corePromise;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function threadPlan(decodeThreads, encodeThreads) {
  const cores = Math.max(2, Math.min(16, Number(globalThis.navigator?.hardwareConcurrency) || 4));
  const requestedDecode = Number.isFinite(Number(decodeThreads))
    ? Number(decodeThreads)
    : Math.round((cores * 7) / 16);
  const decode = Math.max(1, Math.min(cores - 1, Math.floor(requestedDecode)));
  const requestedEncode = Number.isFinite(Number(encodeThreads))
    ? Number(encodeThreads)
    : cores - decode;
  const encode = Math.max(1, Math.min(cores - decode, Math.floor(requestedEncode)));
  return { decode, encode };
}

async function fetchSource(source) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetch(source, { cache: 'no-store' });
    } catch (err) {
      lastError = err;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 120 * (attempt + 1)));
      }
      continue;
    }
    if (!response.ok) {
      throw new Error(`源片源获取失败 (${response.status})`);
    }
    return response;
  }
  throw lastError;
}

async function runOffline(message) {
  const { id, source, crf = 31, preset = 0, decodeThreads, encodeThreads } = message;
  try {
    applyCoreLimit(message.cores);
    const response = await fetchSource(source);
    const input = await response.arrayBuffer();
    const core = await getCore();
    try {
      core.FS.mkdir('/work');
    } catch {
      /* already exists */
    }
    core.FS.writeFile('/work/in.mp4', new Uint8Array(input));
    try {
      core.FS.unlink('/work/out.mp4');
    } catch {
      /* no previous output */
    }
    let lastPercent = -1;
    globalThis.__bvc2Progress = (fraction, seconds, duration) => {
      const percent = Math.max(0, Math.min(100, Math.round(fraction * 100)));
      if (percent === lastPercent) return;
      lastPercent = percent;
      self.postMessage({ type: 'progress', id, percent, seconds, duration });
    };
    const { decode, encode } = threadPlan(decodeThreads, encodeThreads);
    if (coreLimit !== null) {
      self.postMessage({
        type: 'log',
        message: `[bvc2] offline cores=${coreLimit} threads=${decode}/${encode} hw=${globalThis.navigator?.hardwareConcurrency}`,
      });
    }
    const rc = core._bvc2_transcode(
      Number(crf) | 0,
      Number(preset) | 0,
      decode | 0,
      encode | 0,
    );
    if (rc < 0) {
      throw new Error(transcodeErrorMessage('WASM 转码失败', rc));
    }
    const output = core.FS.readFile('/work/out.mp4');
    const buffer = output.buffer.slice(output.byteOffset, output.byteOffset + output.byteLength);
    try {
      core.FS.unlink('/work/in.mp4');
      core.FS.unlink('/work/out.mp4');
    } catch {
      /* ignore */
    }
    self.postMessage({ type: 'done', id, buffer }, [buffer]);
  } catch (err) {
    self.postMessage({ type: 'error', id, message: errText(err) });
  }
}

function transcodeErrorMessage(prefix, rc) {
  if (rc === -48 || rc === -542398533) {
    return `${prefix}：设备内存不足，无法转码该 1080p VVC 分集 (${rc})`;
  }
  return `${prefix} (${rc})`;
}

function errText(err) {
  return err && err.message
    ? `${err.message}${err.stack ? ` | ${err.stack.split('\n').slice(0, 3).join(' / ')}` : ''}`
    : String(err);
}

/* ---------------------- inlined fMP4 pure helpers ---------------------- */

function readU32(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  ) >>> 0;
}

function boxType(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function readBox(bytes, offset, limit) {
  if (offset + 8 > limit) return null;
  let size = readU32(bytes, offset);
  const type = boxType(bytes, offset + 4);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    size = readU32(bytes, offset + 8) * 4294967296 + readU32(bytes, offset + 12);
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) return null;
  return { type, start: offset, headerSize, size, end: offset + size };
}

function concatChunks(chunks) {
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

class Fmp4BoxSplitter {
  constructor() {
    this.pending = new Uint8Array(0);
    this.initBoxes = [];
    this.initDone = false;
    this.segmentBoxes = [];
    this.segmentHasMoof = false;
  }

  push(chunk) {
    if (chunk.length > 0) {
      this.pending = this.pending.length === 0 ? chunk.slice() : concatChunks([this.pending, chunk]);
    }
    const out = [];
    let offset = 0;
    while (offset < this.pending.length) {
      const box = readBox(this.pending, offset, this.pending.length);
      if (!box) break;
      const slice = this.pending.slice(box.start, box.end);
      offset = box.end;
      this.consumeBox(box.type, slice, out);
    }
    if (offset > 0) {
      this.pending = offset >= this.pending.length ? new Uint8Array(0) : this.pending.slice(offset);
    }
    return out;
  }

  consumeBox(type, box, out) {
    if (!this.initDone) {
      if (type === 'ftyp' || type === 'moov' || type === 'free' || type === 'skip') {
        this.initBoxes.push(box);
        if (type === 'moov') {
          out.push({ kind: 'init', bytes: concatChunks(this.initBoxes) });
          this.initBoxes = [];
          this.initDone = true;
        }
        return;
      }
      if (type === 'moof') {
        if (this.initBoxes.length > 0) {
          out.push({ kind: 'init', bytes: concatChunks(this.initBoxes) });
          this.initBoxes = [];
        }
        this.initDone = true;
        this.segmentBoxes = [box];
        this.segmentHasMoof = true;
        return;
      }
      this.initBoxes.push(box);
      return;
    }
    this.segmentBoxes.push(box);
    if (type === 'moof') this.segmentHasMoof = true;
    if (type === 'mdat' && this.segmentHasMoof) {
      out.push({ kind: 'segment', bytes: concatChunks(this.segmentBoxes) });
      this.segmentBoxes = [];
      this.segmentHasMoof = false;
    }
  }
}

function eachChild(bytes, start, end, visit) {
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBox(bytes, offset, end);
    if (!box) break;
    visit(box);
    offset = box.end;
  }
}

function findChild(bytes, start, end, type) {
  let found = null;
  eachChild(bytes, start, end, (box) => {
    if (!found && box.type === type) found = box;
  });
  return found;
}

function hex2(value) {
  return (value & 0xff).toString(16).padStart(2, '0');
}

function parseFmp4InitInfo(bytes) {
  let videoCodec = null;
  let hasAudio = false;
  eachChild(bytes, 0, bytes.length, (box) => {
    if (box.type !== 'moov') return;
    eachChild(bytes, box.start + box.headerSize, box.end, (trak) => {
      if (trak.type !== 'trak') return;
      const mdia = findChild(bytes, trak.start + trak.headerSize, trak.end, 'mdia');
      if (!mdia) return;
      const minf = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'minf');
      if (!minf) return;
      const stbl = findChild(bytes, minf.start + minf.headerSize, minf.end, 'stbl');
      if (!stbl) return;
      const stsd = findChild(bytes, stbl.start + stbl.headerSize, stbl.end, 'stsd');
      if (!stsd) return;
      const entriesStart = stsd.start + stsd.headerSize + 8;
      eachChild(bytes, entriesStart, stsd.end, (entry) => {
        const entryStart = entry.start + entry.headerSize;
        if ((entry.type === 'avc1' || entry.type === 'avc3') && !videoCodec) {
          const childStart = entryStart + 78;
          if (entry.end - childStart >= 8) {
            const avcC = findChild(bytes, childStart, entry.end, 'avcC');
            if (avcC && avcC.end - avcC.start >= avcC.headerSize + 4) {
              const p = avcC.start + avcC.headerSize;
              videoCodec = `avc1.${hex2(bytes[p + 1])}${hex2(bytes[p + 2])}${hex2(bytes[p + 3])}`;
            }
          }
        } else if (entry.type === 'mp4a') {
          hasAudio = true;
        }
      });
    });
  });
  if (!videoCodec) throw new Error('fMP4 init 中未找到 avcC');
  const audioCodec = hasAudio ? 'mp4a.40.2' : null;
  return {
    mimeCodec: `video/mp4; codecs=${audioCodec ? `"${videoCodec}, ${audioCodec}"` : `"${videoCodec}"`}`,
    videoCodec,
    audioCodec,
    hasAudio,
  };
}

/* --------------------------- streaming pipeline --------------------------- */

const PAGE_SIZE = 262144;
const MAX_CACHE_PAGES = 128; // 32 MiB JS page cache
const HEAD_PREFETCH_BYTES = 4 * 1024 * 1024;
const TAIL_PREFETCH_BYTES = 8 * 1024 * 1024;
const PREFETCH_AHEAD_BYTES = 1024 * 1024;
const MAX_ACCUMULATE_BYTES = 256 * 1024 * 1024;
const PUMP_BUDGET_MS = 16;

let activeStream = null;

async function runStream(message) {
  const job = {
    id: message.id,
    source: message.source,
    crf: Number.isFinite(Number(message.crf)) ? Number(message.crf) : 27,
    preset: Number.isFinite(Number(message.preset)) ? Number(message.preset) : 0,
    decodeThreads: message.decodeThreads,
    encodeThreads: message.encodeThreads,
    cores: message.cores,
    accumulate: message.accumulate,
    startTime: Number.isFinite(Number(message.startTime)) ? Math.max(0, Number(message.startTime)) : 0,
    paused: false,
    cancelled: false,
    restart: false,
    restartTime: null,
    abort: new AbortController(),
  };
  activeStream = job;
  try {
    applyCoreLimit(message.cores);
    await executeStream(job);
  } catch (err) {
    if (!job.cancelled || job.restart) {
      self.postMessage({ type: 'stream-error', id: job.id, message: errText(err) });
    }
  } finally {
    if (activeStream === job) activeStream = null;
    if (job.restart && !job.cancelled) {
      const next = { ...message, startTime: job.restartTime };
      void runStream(next);
    }
  }
}

async function executeStream(job) {
  const { id } = job;
  const abortSignal = job.abort.signal;
  const pageCache = new Map();
  const pagePromises = new Map();
  const installed = new Set();
  let totalSize = 0;
  let core = null;
  let lastProgressPercent = -1;
  let lastProgressSeconds = -1;

  const touchPage = (idx) => {
    const value = pageCache.get(idx);
    if (value === undefined) return undefined;
    pageCache.delete(idx);
    pageCache.set(idx, value);
    return value;
  };

  const trimCache = () => {
    while (pageCache.size > MAX_CACHE_PAGES) {
      const oldest = pageCache.keys().next().value;
      if (oldest === undefined) break;
      pageCache.delete(oldest);
    }
  };

  const cacheWholeFile = (whole) => {
    if (!totalSize) totalSize = whole.length;
    for (let offset = 0, idx = 0; offset < whole.length; offset += PAGE_SIZE, idx += 1) {
      const end = Math.min(whole.length, offset + PAGE_SIZE);
      if (!pageCache.has(idx)) pageCache.set(idx, whole.slice(offset, end));
    }
    trimCache();
  };

  const fetchPage = (idx) => {
    if (pageCache.has(idx)) return Promise.resolve(touchPage(idx));
    if (totalSize > 0 && idx * PAGE_SIZE >= totalSize) return Promise.resolve(new Uint8Array(0));
    if (pagePromises.has(idx)) return pagePromises.get(idx);
    const task = (async () => {
      const start = idx * PAGE_SIZE;
      const end = start + PAGE_SIZE - 1;
      let attempts = 0;
      for (;;) {
        attempts += 1;
        try {
          const response = await fetch(job.source, {
            headers: { Range: `bytes=${start}-${end}` },
            cache: 'no-store',
            signal: abortSignal,
          });
          if (response.status === 416) {
            if (!totalSize) totalSize = start;
            return new Uint8Array(0);
          }
          if (!response.ok && response.status !== 206) {
            throw new Error(`源分片获取失败 (${response.status})`);
          }
          const contentRange = response.headers.get('Content-Range');
          if (contentRange) {
            const match = /\/(\d+)\s*$/.exec(contentRange);
            if (match) totalSize = Number(match[1]);
          } else if (response.status === 200) {
            const length = Number(response.headers.get('Content-Length') || 0);
            if (!totalSize && length > 0) totalSize = length;
          }
          const raw = new Uint8Array(await response.arrayBuffer());
          if (response.status === 200 && raw.length > PAGE_SIZE) {
            cacheWholeFile(raw);
            return pageCache.get(idx) || new Uint8Array(0);
          }
          let bytes = raw;
          if (!totalSize && raw.length > 0 && response.status === 200) totalSize = raw.length;
          if (totalSize > 0 && start + bytes.length > totalSize) {
            bytes = bytes.subarray(0, Math.max(0, totalSize - start));
          }
          if (bytes.length > 0) pageCache.set(idx, bytes);
          trimCache();
          return bytes;
        } catch (err) {
          if (job.cancelled || abortSignal.aborted) throw err;
          if (attempts >= 3) throw err;
          await sleep(100 * attempts);
        }
      }
    })();
    pagePromises.set(idx, task);
    task.finally(() => pagePromises.delete(idx)).catch(() => undefined);
    return task;
  };

  const fetchRangePages = async (start, end) => {
    const first = Math.max(0, Math.floor(start / PAGE_SIZE));
    const last = Math.max(first, Math.floor((Math.max(start + 1, end) - 1) / PAGE_SIZE));
    const wanted = [];
    for (let idx = first; idx <= last; idx += 1) {
      if (!pageCache.has(idx)) wanted.push(idx);
    }
    let cursor = 0;
    const workerCount = Math.min(6, wanted.length);
    const runners = [];
    for (let i = 0; i < workerCount; i += 1) {
      runners.push((async () => {
        for (;;) {
          if (job.cancelled) return;
          const position = cursor;
          cursor += 1;
          if (position >= wanted.length) return;
          await fetchPage(wanted[position]);
        }
      })());
    }
    await Promise.all(runners);
    const all = [];
    for (let idx = first; idx <= last; idx += 1) all.push(idx);
    return all;
  };

  const installPages = (indices) => {
    for (const idx of indices) {
      if (installed.has(idx) || !core) continue;
      const bytes = pageCache.get(idx);
      if (!bytes || bytes.length <= 0) continue;
      syncHeapViews(core);
      const ptr = core._malloc(bytes.length) >>> 0;
      // _malloc 自身可能触发共享内存增长，主线程缓存的 HEAPU8 会过期；
      // 必须在分配之后再同步一次视图，再检查长度与拷贝。
      syncHeapViews(core);
      if (!ptr || ptr + bytes.length > core.HEAPU8.length) throw new Error('WASM 内存分配失败');
      try {
        core.HEAPU8.set(bytes, ptr);
        core._bvc2_stream_provide(ptr, bytes.length, idx * PAGE_SIZE);
      } finally {
        core._free(ptr);
      }
      installed.add(idx);
    }
  };

  const ensureRange = async (start, end) => {
    const indices = await fetchRangePages(start, end);
    installPages(indices);
  };

  try {
    // 先拉第一页拿 total 大小；若服务端不支持 Range 返回 200，则整包缓存。
    await fetchPage(0);
    if (!(totalSize > 0)) throw new Error('无法获取源片源大小');
    const headEnd = Math.min(totalSize, HEAD_PREFETCH_BYTES);
    const tailStart = Math.max(0, totalSize - TAIL_PREFETCH_BYTES);
    await fetchRangePages(0, headEnd);

    // 判断 moov 是否已经在文件头（faststart）：扫描头部顶层 box 类型。
    const cachedByte = (offset) => {
      const idx = Math.floor(offset / PAGE_SIZE);
      const page = pageCache.get(idx);
      if (!page) return -1;
      const inPage = offset - idx * PAGE_SIZE;
      return inPage >= 0 && inPage < page.length ? page[inPage] : -1;
    };
    const readCachedU32 = (offset) => {
      let value = 0;
      for (let i = 0; i < 4; i += 1) {
        const b = cachedByte(offset + i);
        if (b < 0) return -1;
        value = value * 256 + b;
      }
      return value;
    };
    let headHasMoov = false;
    let boxOffset = 0;
    while (boxOffset + 8 <= headEnd) {
      const size = readCachedU32(boxOffset);
      if (size < 0) break;
      let type = '';
      for (let i = 0; i < 4; i += 1) {
        const b = cachedByte(boxOffset + 4 + i);
        if (b < 0) break;
        type += String.fromCharCode(b);
      }
      if (type === 'moov') {
        headHasMoov = true;
        break;
      }
      if (size < 8) break;
      boxOffset += size;
    }
    if (!headHasMoov && tailStart < totalSize) {
      await fetchRangePages(tailStart, totalSize);
    }

    core = await getCore();
    if (job.cancelled) return;
    const threads = threadPlan(job.decodeThreads, job.encodeThreads);
    if (coreLimit !== null) {
      self.postMessage({
        type: 'log',
        message: `[bvc2] stream cores=${coreLimit} threads=${threads.decode}/${threads.encode} hw=${globalThis.navigator?.hardwareConcurrency}`,
      });
    }

    const accumulated = [];
    let accumulatedBytes = 0;
    let initInfo = null;
    let duration = 0;
    let width = 0;
    let height = 0;
    let hasAudio = false;
    let startTime = job.startTime;
    let endTime = job.startTime;
    let done = false;
    let mediaSegmentsEmitted = 0;
    let splitter = new Fmp4BoxSplitter();
    let suppressInit = false;

    const reportProgress = () => {
      if (!core) return;
      const seconds = Number(core._bvc2_stream_position()) || 0;
      const percent = duration > 0
        ? Math.max(0, Math.min(100, Math.round((seconds / duration) * 100)))
        : 0;
      if (percent !== lastProgressPercent && (seconds - lastProgressSeconds >= 0.25 || percent === 100)) {
        lastProgressPercent = percent;
        lastProgressSeconds = seconds;
        self.postMessage({ type: 'stream-progress', id, percent, seconds, duration });
      }
    };

    const accumulate = (bytes) => {
      // 只有从头开始且调用方需要整集缓存时才拼回；全剧边转边播传入 accumulate:false，
      // seek 重启只播半段，同样不占用内存也不上传。
      if (job.accumulate === false || job.startTime > 0) return;
      if (accumulatedBytes + bytes.length > MAX_ACCUMULATE_BYTES) return;
      accumulated.push(bytes.slice());
      accumulatedBytes += bytes.length;
    };

    const drainOutput = () => {
      for (;;) {
        const length = core._bvc2_stream_output_len();
        if (length <= 0) break;
        const ptr = core._bvc2_stream_output_ptr() >>> 0;
        syncHeapViews(core);
        const bytes = core.HEAPU8.slice(ptr, ptr + length);
        core._bvc2_stream_output_consume(length);
        const chunks = splitter.push(bytes);
        for (const chunk of chunks) {
          if (chunk.kind === 'init') {
            if (suppressInit) continue;
            if (initInfo) continue;
            accumulate(chunk.bytes);
            initInfo = parseFmp4InitInfo(chunk.bytes);
            duration = Number(core._bvc2_stream_duration()) || 0;
            width = Number(core._bvc2_stream_width()) || 0;
            height = Number(core._bvc2_stream_height()) || 0;
            hasAudio = !!core._bvc2_stream_has_audio();
            if (job.startTime > 0) startTime = job.startTime;
            const payload = chunk.bytes.slice();
            self.postMessage(
              {
                type: 'stream-init',
                id,
                data: payload.buffer,
                codec: initInfo.mimeCodec,
                videoCodec: initInfo.videoCodec,
                hasAudio,
                width,
                height,
                duration,
                startTime,
              },
              [payload.buffer],
            );
          } else if (initInfo) {
            accumulate(chunk.bytes);
            mediaSegmentsEmitted += 1;
            const segmentStart = endTime;
            const position = Number(core._bvc2_stream_position()) || segmentStart;
            endTime = Math.max(segmentStart, position);
            const payload = chunk.bytes.slice();
            self.postMessage(
              {
                type: 'stream-segment',
                id,
                data: payload.buffer,
                startTime: segmentStart,
                endTime,
              },
              [payload.buffer],
            );
          }
        }
        reportProgress();
      }
    };

    const waitWhilePaused = async () => {
      while (job.paused && !job.cancelled) {
        await sleep(15);
      }
    };

    const provideMissingInput = async (needStart, needEnd) => {
      const aheadEnd = Math.min(totalSize, needEnd + PREFETCH_AHEAD_BYTES);
      // 先保证当前需要区间，再顺手预取一小段（不阻塞当前区间）。
      const current = await fetchRangePages(needStart, needEnd);
      installPages(current);
      if (aheadEnd > needEnd) {
        void fetchRangePages(needEnd, aheadEnd);
      }
    };

    for (let attemptIter = 0; attemptIter < 2; attemptIter += 1) {
      const startArg = attemptIter === 0
        ? job.startTime
        : (job.startTime > 0 ? -job.startTime : 0);
      if (attemptIter > 0) {
        try {
          core._bvc2_stream_close();
        } catch {
          /* ignore */
        }
        installed.clear();
        splitter = new Fmp4BoxSplitter();
        suppressInit = initInfo != null;
        done = false;
        endTime = job.startTime;
        mediaSegmentsEmitted = 0;
        lastProgressPercent = -1;
        lastProgressSeconds = -1;
      }

      let openRc = -1;
      for (let attempt = 0; attempt < 128; attempt += 1) {
        if (job.cancelled) return;
        openRc = core._bvc2_stream_open(
          totalSize,
          job.crf | 0,
          job.preset | 0,
          threads.decode | 0,
          threads.encode | 0,
          startArg,
        );
        if (attempt === 0 && openRc === 1) {
          // 第一次调用已创建 C 侧上下文；把预取好的头/尾页立刻灌进去，
          // 这样 non-faststart 的 moov 读取不会中途遇到 EAGAIN。
          const prefetched = [...pageCache.keys()].sort((a, b) => a - b);
          installPages(prefetched);
        }
        if (openRc === 0 || openRc === 2) break;
        if (openRc === 1) {
          const needStart = Math.max(0, core._bvc2_stream_need_start());
          const needEnd = Math.min(totalSize, Math.max(needStart + 1, core._bvc2_stream_need_end()));
          await ensureRange(needStart, needEnd);
          continue;
        }
        throw new Error(`WASM 流式转码初始化失败 (${openRc})`);
      }
      if (openRc !== 0 && openRc !== 2) {
        const ns = core._bvc2_stream_need_start();
        const ne = core._bvc2_stream_need_end();
        throw new Error(
          `WASM 流式转码初始化未完成 (rc=${openRc}, total=${totalSize}, need=${ns}-${ne}, installed=${[...installed].join(',')})`,
        );
      }

      let retry = false;
      if (openRc === 2) {
        done = true;
      }

      while (!job.cancelled && !done) {
        drainOutput();
        if (job.paused) {
          await waitWhilePaused();
          continue;
        }
        const rc = core._bvc2_stream_pump(PUMP_BUDGET_MS);
        drainOutput();
        if (rc === 2) {
          done = true;
          break;
        }
        if (rc === 0) {
          await sleep(0);
          continue;
        }
        if (rc === 1) {
          const needStart = Math.max(0, core._bvc2_stream_need_start());
          const needEnd = Math.min(totalSize, Math.max(needStart + 1, core._bvc2_stream_need_end()));
          await provideMissingInput(needStart, needEnd);
          await sleep(0);
          continue;
        }
        if (attemptIter === 0 && job.startTime > 0 && mediaSegmentsEmitted === 0) {
          // 直接 seek 落在不可独立解码的 VVC 关键帧（open GOP）时，
          // 回退为从文件头解码并丢弃目标时间之前的帧。
          retry = true;
          break;
        }
        throw new Error(transcodeErrorMessage('WASM 流式转码失败', rc));
      }
      if (job.cancelled) return;
      if (retry) continue;
      if (done) break;
    }

    if (job.cancelled) return;

    drainOutput();
    reportProgress();
    if (duration > 0) {
      self.postMessage({
        type: 'stream-progress',
        id,
        percent: 100,
        seconds: duration,
        duration,
      });
    }
    let fullBuffer;
    if (accumulatedBytes > 0) {
      const merged = new Uint8Array(accumulatedBytes);
      let offset = 0;
      for (const chunk of accumulated) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      fullBuffer = merged.buffer;
    }
    if (fullBuffer) {
      self.postMessage(
        {
          type: 'stream-done',
          id,
          totalBytes: accumulatedBytes,
          duration,
          complete: true,
          buffer: fullBuffer,
        },
        [fullBuffer],
      );
    } else {
      self.postMessage({
        type: 'stream-done',
        id,
        totalBytes: accumulatedBytes,
        duration,
        complete: true,
      });
    }
  } finally {
    if (core) {
      try {
        core._bvc2_stream_close();
      } catch {
        /* ignore */
      }
    }
  }
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === 'transcode') {
    void runOffline(message);
    return;
  }
  if (message.type === 'stream-control') {
    const job = activeStream;
    if (!job || message.id !== job.id) return;
    if (message.action === 'cancel') {
      job.cancelled = true;
      job.abort.abort();
    } else if (message.action === 'pause') {
      job.paused = true;
    } else if (message.action === 'resume') {
      job.paused = false;
    } else if (message.action === 'seek') {
      const target = Number(message.seekTime);
      job.restart = true;
      job.restartTime = Number.isFinite(target) && target > 0 ? target : 0;
      job.cancelled = true;
      job.abort.abort();
    }
    return;
  }
  if (message.type === 'stream-transcode') {
    if (activeStream) {
      activeStream.cancelled = true;
      activeStream.abort.abort();
    }
    void runStream(message);
  }
};
