/**
 * 纯函数工具：fMP4 box 扫描/分段、avcC → MIME codec 解析、MSE 背压状态。
 * 不依赖 DOM，可直接在 Worker、浏览器与 node:test 中使用。
 */

export interface Fmp4BoxChunk {
  kind: 'init' | 'segment';
  bytes: Uint8Array;
}

export interface Fmp4InitInfo {
  mimeCodec: string;
  videoCodec: string;
  audioCodec: string | null;
  hasAudio: boolean;
}

interface BoxInfo {
  type: string;
  start: number;
  headerSize: number;
  size: number;
  end: number;
}

function readU32(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  ) >>> 0;
}

function boxType(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function readBox(bytes: Uint8Array, offset: number, limit: number): BoxInfo | null {
  if (offset + 8 > limit) return null;
  let size = readU32(bytes, offset);
  const type = boxType(bytes, offset + 4);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    const hi = readU32(bytes, offset + 8);
    const lo = readU32(bytes, offset + 12);
    size = hi * 4294967296 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) return null;
  return { type, start: offset, headerSize, size, end: offset + size };
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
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

/**
 * 增量切分 fMP4 字节流：ftyp+moov 作为 init；每个完整 moof+mdat 组作为 media segment。
 * 不完整的 box 会留在内部缓冲，直到后续 push 补齐。
 */
export class Fmp4BoxSplitter {
  private pending: Uint8Array = new Uint8Array(0);
  private initBoxes: Uint8Array[] = [];
  private initDone = false;
  private segmentBoxes: Uint8Array[] = [];
  private segmentHasMoof = false;

  get bufferedBytes(): number {
    return this.pending.length;
  }

  push(chunk: Uint8Array): Fmp4BoxChunk[] {
    if (chunk.length > 0) {
      // 单个顶层 box 上限 64 MiB：防止畸形/异常未闭合长度导致 pending 无限增长与全量拷贝
      if (this.pending.length + chunk.length > 64 * 1024 * 1024) {
        this.pending = new Uint8Array(0);
        this.segmentBoxes = [];
        this.segmentHasMoof = false;
        throw new Error('fMP4 单个 box 超出大小上限（64 MiB）');
      }
      this.pending = this.pending.length === 0 ? chunk.slice() : concatBytes([this.pending, chunk]);
    }
    const out: Fmp4BoxChunk[] = [];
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

  private consumeBox(type: string, box: Uint8Array, out: Fmp4BoxChunk[]): void {
    if (!this.initDone) {
      if (type === 'ftyp' || type === 'moov' || type === 'free' || type === 'skip') {
        this.initBoxes.push(box);
        if (type === 'moov') {
          out.push({ kind: 'init', bytes: concatBytes(this.initBoxes) });
          this.initBoxes = [];
          this.initDone = true;
        }
        return;
      }
      if (type === 'moof') {
        if (this.initBoxes.length > 0) {
          out.push({ kind: 'init', bytes: concatBytes(this.initBoxes) });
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
      out.push({ kind: 'segment', bytes: concatBytes(this.segmentBoxes) });
      this.segmentBoxes = [];
      this.segmentHasMoof = false;
    }
  }
}

function eachChild(bytes: Uint8Array, start: number, end: number, visit: (box: BoxInfo) => void): void {
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBox(bytes, offset, end);
    if (!box) break;
    visit(box);
    offset = box.end;
  }
}

function findChild(bytes: Uint8Array, start: number, end: number, type: string): BoxInfo | null {
  let found: BoxInfo | null = null;
  eachChild(bytes, start, end, (box) => {
    if (!found && box.type === type) found = box;
  });
  return found;
}

function hex2(value: number): string {
  return (value & 0xff).toString(16).padStart(2, '0');
}

function parseMoovInit(bytes: Uint8Array, start: number, end: number): { videoCodec: string | null; hasAudio: boolean } {
  let videoCodec: string | null = null;
  let hasAudio = false;
  const moov = findChild(bytes, start, end, 'moov');
  if (!moov) return { videoCodec, hasAudio };
  eachChild(bytes, moov.start + moov.headerSize, moov.end, (trak) => {
    if (trak.type !== 'trak') return;
    const mdia = findChild(bytes, trak.start + trak.headerSize, trak.end, 'mdia');
    if (!mdia) return;
    const minf = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'minf');
    if (!minf) return;
    const stbl = findChild(bytes, minf.start + minf.headerSize, minf.end, 'stbl');
    if (!stbl) return;
    const stsd = findChild(bytes, stbl.start + stbl.headerSize, stbl.end, 'stsd');
    if (!stsd) return;
    const entriesStart = stsd.start + stsd.headerSize + 8; // version/flags + entry_count
    eachChild(bytes, entriesStart, stsd.end, (entry) => {
      const entryStart = entry.start + entry.headerSize;
      if (entry.type === 'avc1' || entry.type === 'avc3') {
        if (!videoCodec) {
          // VisualSampleEntry: 6 reserved + 2 data_ref_index + 16 predefined/reserved + 2 width + 2 height
          // + 4 horiz/vert resolution + 4 reserved + 2 frame_count + 32 compressorname + 2 depth + 2 reserved
          const childStart = entryStart + 78;
          if (entry.end - childStart >= 8) {
            const avcC = findChild(bytes, childStart, entry.end, 'avcC');
            if (avcC && avcC.end - avcC.start >= avcC.headerSize + 4) {
              const p = avcC.start + avcC.headerSize;
              const codec = `avc1.${hex2(bytes[p + 1])}${hex2(bytes[p + 2])}${hex2(bytes[p + 3])}`;
              videoCodec = codec;
            }
          }
        }
      } else if (entry.type === 'mp4a') {
        hasAudio = true;
      } else if (entry.type === 'hvc1' || entry.type === 'hev1') {
        // 不会出现在转码输出中，但保留识别避免误判无视频轨。
        if (!videoCodec) {
          const childStart = entryStart + 78;
          const hvcC = findChild(bytes, childStart, entry.end, 'hvcC');
          if (hvcC && hvcC.end - hvcC.start >= hvcC.headerSize + 1) {
            videoCodec = 'hvc1.1.6.L93.B0';
          }
        }
      }
    });
  });
  return { videoCodec, hasAudio };
}

/** 从 fMP4 init segment（ftyp+moov）解析 MSE 可用的 mimeCodec，例如 video/mp4; codecs="avc1.640028, mp4a.40.2"。 */
export function parseFmp4InitInfo(bytes: Uint8Array): Fmp4InitInfo {
  let videoCodec: string | null = null;
  let hasAudio = false;
  eachChild(bytes, 0, bytes.length, (box) => {
    if (box.type !== 'moov') return;
    const info = parseMoovInit(bytes, box.start, box.end);
    if (info.videoCodec) videoCodec = info.videoCodec;
    if (info.hasAudio) hasAudio = true;
  });
  if (!videoCodec) throw new Error('fMP4 init 中未找到 avcC');
  const audioCodec = hasAudio ? 'mp4a.40.2' : null;
  const codecs = audioCodec ? `"${videoCodec}, ${audioCodec}"` : `"${videoCodec}"`;
  return {
    mimeCodec: `video/mp4; codecs=${codecs}`,
    videoCodec,
    audioCodec,
    hasAudio,
  };
}

export const STREAM_HIGH_WATER_SEC = 20;
export const STREAM_LOW_WATER_SEC = 8;

/** 背压滞回：落后缓冲 >20s 暂停生产，<8s 恢复；中间保持当前状态。 */
export function nextStreamFlowState(
  paused: boolean,
  bufferedAheadSec: number,
): 'pause' | 'resume' | null {
  if (!Number.isFinite(bufferedAheadSec)) return null;
  if (!paused && bufferedAheadSec > STREAM_HIGH_WATER_SEC) return 'pause';
  if (paused && bufferedAheadSec < STREAM_LOW_WATER_SEC) return 'resume';
  return null;
}

export interface BufferedRangesLike {
  length: number;
  start(index: number): number;
  end(index: number): number;
}

export function bufferedEndSeconds(ranges: BufferedRangesLike | null | undefined): number {
  if (!ranges || ranges.length <= 0) return 0;
  let end = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    try {
      const value = ranges.end(i);
      if (Number.isFinite(value) && value > end) end = value;
    } catch {
      /* ignore degenerate range */
    }
  }
  return end;
}

export function bufferedAheadSeconds(
  ranges: BufferedRangesLike | null | undefined,
  currentTime: number,
): number {
  const end = bufferedEndSeconds(ranges);
  const current = Number.isFinite(currentTime) ? currentTime : 0;
  return Math.max(0, end - current);
}

export function isTimeBuffered(ranges: BufferedRangesLike | null | undefined, time: number): boolean {
  if (!ranges || !Number.isFinite(time)) return false;
  for (let i = 0; i < ranges.length; i += 1) {
    try {
      if (time >= ranges.start(i) - 0.05 && time <= ranges.end(i) - 0.05) return true;
    } catch {
      /* ignore */
    }
  }
  return false;
}

export interface Fmp4TrackTimescaleEntry {
  trackId: number;
  kind: 'video' | 'audio' | 'other';
  timescale: number;
}

export interface Fmp4TrackTimescalesDetailed {
  video: number;
  audio: number;
  tracks: Fmp4TrackTimescaleEntry[];
}

export interface Fmp4TrackTimescales {
  video: number;
  audio: number;
}

/** 从 fMP4 init（ftyp+moov）解析每条轨道的 track_ID、类型与 media timescale。 */
export function parseFmp4TrackTimescalesDetailed(bytes: Uint8Array): Fmp4TrackTimescalesDetailed {
  const tracks: Fmp4TrackTimescaleEntry[] = [];
  let video = 0;
  let audio = 0;
  eachChild(bytes, 0, bytes.length, (top) => {
    if (top.type !== 'moov') return;
    eachChild(bytes, top.start + top.headerSize, top.end, (trak) => {
      if (trak.type !== 'trak') return;
      const tkhd = findChild(bytes, trak.start + trak.headerSize, trak.end, 'tkhd');
      const mdia = findChild(bytes, trak.start + trak.headerSize, trak.end, 'mdia');
      if (!mdia) return;
      let trackId = tracks.length + 1;
      if (tkhd && tkhd.end - tkhd.start >= tkhd.headerSize + 24) {
        const payload = tkhd.start + tkhd.headerSize;
        const version = bytes[payload];
        trackId = version === 1 ? readU32(bytes, payload + 20) : readU32(bytes, payload + 12);
      }
      let kind: Fmp4TrackTimescaleEntry['kind'] = 'other';
      const hdlr = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'hdlr');
      if (hdlr && hdlr.end - hdlr.start >= hdlr.headerSize + 12) {
        const handler = boxType(bytes, hdlr.start + hdlr.headerSize + 8);
        if (handler === 'vide') kind = 'video';
        else if (handler === 'soun') kind = 'audio';
      }
      if (kind === 'other') {
        const minf = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'minf');
        const stbl = minf ? findChild(bytes, minf.start + minf.headerSize, minf.end, 'stbl') : null;
        const stsd = stbl ? findChild(bytes, stbl.start + stbl.headerSize, stbl.end, 'stsd') : null;
        if (stsd) {
          const entriesStart = stsd.start + stsd.headerSize + 8;
          eachChild(bytes, entriesStart, stsd.end, (entry) => {
            if (entry.type === 'avc1' || entry.type === 'avc3' || entry.type === 'hvc1' || entry.type === 'hev1') {
              if (kind === 'other') kind = 'video';
            } else if (entry.type === 'mp4a') {
              if (kind === 'other') kind = 'audio';
            }
          });
        }
      }
      let timescale = 0;
      const mdhd = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'mdhd');
      if (mdhd && mdhd.end - mdhd.start >= mdhd.headerSize + 16) {
        const payload = mdhd.start + mdhd.headerSize;
        const version = bytes[payload];
        const offset = version === 1 ? payload + 20 : payload + 12;
        if (offset + 4 <= mdhd.end) timescale = readU32(bytes, offset);
      }
      if (timescale > 0) {
        tracks.push({ trackId, kind, timescale });
        if (kind === 'video' && !video) video = timescale;
        if (kind === 'audio' && !audio) audio = timescale;
      }
    });
  });
  return { video, audio, tracks };
}

/** 解析视频轨与音频轨的 media timescale；没有对应轨道时为 0。 */
export function parseFmp4TrackTimescales(bytes: Uint8Array): Fmp4TrackTimescales {
  const detailed = parseFmp4TrackTimescalesDetailed(bytes);
  return { video: detailed.video, audio: detailed.audio };
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function makeBoxBytes(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(payload, 8);
  return out;
}

function rewriteTfdtPayload(payload: Uint8Array, deltaUnits: number): Uint8Array {
  if (payload.length < 8) return payload;
  const version = payload[0];
  if (version === 0) {
    const old = readU32(payload, 4);
    const next = old + deltaUnits;
    if (next >= 0 && next <= 0xffffffff) {
      const out = payload.slice();
      writeU32(out, 4, next);
      return out;
    }
    if (next < 0) {
      // 负偏移不允许回绕成巨大正时间戳，钳制到 0
      const out = payload.slice();
      writeU32(out, 4, 0);
      return out;
    }
    // version 0 只有 32 位，溢出时升级为 version 1（64 位 baseMediaDecodeTime）。
    const out = new Uint8Array(12);
    out[0] = 1;
    out[1] = payload[1];
    out[2] = payload[2];
    out[3] = payload[3];
    new DataView(out.buffer).setBigUint64(4, BigInt(Math.trunc(next)), false);
    return out;
  }
  if (payload.length < 12) return payload;
  const out = payload.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const old = view.getBigUint64(4, false);
  const next = old + BigInt(Math.trunc(deltaUnits));
  view.setBigUint64(4, next < 0n ? 0n : next, false);
  return out;
}

/**
 * 把 fMP4 media segment 中每个 moof/traf/tfdt 的 baseMediaDecodeTime 平移 deltaSeconds。
 * tfdt 的单位是各自 track 的 media timescale，所以必须传入从该集 init 解析出的
 * `parseFmp4TrackTimescalesDetailed(initBytes)`（或 `{video, audio}`）。
 * 缺失 timescales 时按 track_ID 1=视频、2=音频兜底；都没有则视作 1000。
 * version 0 溢出 32 位时自动升为 version 1，并重建 tfdt/traf/moof 的 box 大小。
 */
export function offsetFmp4Tfdt(
  bytes: Uint8Array,
  deltaSeconds: number,
  timescales?: Fmp4TrackTimescales | Fmp4TrackTimescalesDetailed,
): Uint8Array {
  if (!Number.isFinite(deltaSeconds) || deltaSeconds === 0) return bytes.slice();
  const detailed = timescales && 'tracks' in timescales ? timescales : null;
  const basic = timescales && 'video' in timescales ? timescales : { video: 0, audio: 0 };
  let trafOrdinal = 0;
  const resolveTimescale = (trackId: number): number => {
    if (detailed) {
      const found = detailed.tracks.find((track) => track.trackId === trackId);
      if (found) return found.timescale;
      if (detailed.video > 0) return detailed.video;
      if (detailed.audio > 0) return detailed.audio;
    }
    if (basic.video > 0 || basic.audio > 0) {
      if (trackId === 1 && basic.video > 0) return basic.video;
      if (trackId === 2 && basic.audio > 0) return basic.audio;
      if (trafOrdinal === 0 && basic.video > 0) return basic.video;
      if (basic.audio > 0) return basic.audio;
      return basic.video;
    }
    return 1000;
  };
  const parts: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const top = readBox(bytes, offset, bytes.length);
    if (!top) {
      parts.push(bytes.slice(offset));
      break;
    }
    offset = top.end;
    if (top.type !== 'moof') {
      parts.push(bytes.slice(top.start, top.end));
      continue;
    }
    const moofChildren: Uint8Array[] = [];
    eachChild(bytes, top.start + top.headerSize, top.end, (child) => {
      if (child.type !== 'traf') {
        moofChildren.push(bytes.slice(child.start, child.end));
        return;
      }
      const tfhd = findChild(bytes, child.start + child.headerSize, child.end, 'tfhd');
      let trackId = trafOrdinal + 1;
      if (tfhd && tfhd.end - tfhd.start >= tfhd.headerSize + 8) {
        trackId = readU32(bytes, tfhd.start + tfhd.headerSize + 4);
      }
      const timescale = resolveTimescale(trackId);
      const deltaUnits = Math.round(deltaSeconds * timescale);
      trafOrdinal += 1;
      const trafChildren: Uint8Array[] = [];
      eachChild(bytes, child.start + child.headerSize, child.end, (grand) => {
        if (grand.type === 'tfdt') {
          const payload = bytes.slice(grand.start + grand.headerSize, grand.end);
          trafChildren.push(makeBoxBytes('tfdt', rewriteTfdtPayload(payload, deltaUnits)));
        } else {
          trafChildren.push(bytes.slice(grand.start, grand.end));
        }
      });
      let payloadLen = 0;
      for (const part of trafChildren) payloadLen += part.length;
      const trafPayload = new Uint8Array(payloadLen);
      let cursor = 0;
      for (const part of trafChildren) {
        trafPayload.set(part, cursor);
        cursor += part.length;
      }
      moofChildren.push(makeBoxBytes('traf', trafPayload));
    });
    let moofPayloadLen = 0;
    for (const part of moofChildren) moofPayloadLen += part.length;
    const moofPayload = new Uint8Array(moofPayloadLen);
    let cursor = 0;
    for (const part of moofChildren) {
      moofPayload.set(part, cursor);
      cursor += part.length;
    }
    parts.push(makeBoxBytes('moof', moofPayload));
  }
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export function transcodeProgressPercent(seconds: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(seconds)) return 0;
  const fraction = Math.max(0, Math.min(1, seconds / duration));
  return Math.round(fraction * 100);
}
