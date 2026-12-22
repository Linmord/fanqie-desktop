import createBvc2Core from '/wasm/bvc2/bvc2-core.js';

let corePromise = null;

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

self.onmessage = async (event) => {
  const message = event.data || {};
  if (message.type !== 'transcode') return;
  const { id, source, crf = 31, preset = 0, decodeThreads, encodeThreads } = message;
  try {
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
    const cores = Math.max(2, Math.min(16, Number(globalThis.navigator?.hardwareConcurrency) || 4));
    const requestedDecode = Number.isFinite(Number(decodeThreads))
      ? Number(decodeThreads)
      : Math.round(cores * 7 / 16);
    const decode = Math.max(1, Math.min(cores - 1, Math.floor(requestedDecode)));
    const requestedEncode = Number.isFinite(Number(encodeThreads))
      ? Number(encodeThreads)
      : cores - decode;
    const encode = Math.max(1, Math.min(cores - decode, Math.floor(requestedEncode)));
    const rc = core._bvc2_transcode(
      Number(crf) | 0,
      Number(preset) | 0,
      decode | 0,
      encode | 0,
    );
    if (rc < 0) {
      throw new Error(`WASM 转码失败 (${rc})`);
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
    self.postMessage({
      type: 'error',
      id,
      message: err && err.message
        ? `${err.message}${err.stack ? ` | ${err.stack.split('\n').slice(0, 3).join(' / ')}` : ''}`
        : String(err),
    });
  }
};
