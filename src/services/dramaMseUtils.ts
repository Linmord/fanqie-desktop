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

const INIT_VISUAL_ENTRY_TYPES = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'vvc1', 'vvi1']);
const INIT_AUDIO_ENTRY_TYPES = new Set(['mp4a', 'enca', 'ac-3', 'ec-3', 'Opus']);
const INIT_IGNORED_STSD_CHILDREN = new Set(['free', 'skip', 'btrt']);

function initSigPush(parts: Uint8Array[], type: string, payload: Uint8Array): void {
  const out = new Uint8Array(8 + payload.length);
  writeU32(out, 0, out.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(payload, 8);
  parts.push(out);
}

function initSigConcat(parts: Uint8Array[]): Uint8Array {
  return concatBytes(parts);
}

function initFixedPayload(bytes: Uint8Array, box: BoxInfo): Uint8Array {
  return bytes.subarray(box.start + box.headerSize, box.end);
}

function esdsSizeBytes(size: number): number[] {
  const digits: number[] = [size & 0x7f];
  size >>>= 7;
  while (size > 0) {
    digits.unshift(0x80 | (size & 0x7f));
    size >>>= 7;
  }
  return digits;
}

function encodeEsdsDescriptor(tag: number, content: Uint8Array): Uint8Array {
  const sizeBytes = esdsSizeBytes(content.length);
  const out = new Uint8Array(1 + sizeBytes.length + content.length);
  out[0] = tag;
  out.set(sizeBytes, 1);
  out.set(content, 1 + sizeBytes.length);
  return out;
}

function normalizeEsdsDescriptors(bytes: Uint8Array, start: number, end: number): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let pos = start;
  while (pos < end) {
    const tag = bytes[pos];
    pos += 1;
    let size = 0;
    let count = 0;
    let done = false;
    while (pos < end && count < 4) {
      const b = bytes[pos];
      pos += 1;
      size = (size << 7) | (b & 0x7f);
      count += 1;
      if ((b & 0x80) === 0) {
        done = true;
        break;
      }
    }
    if (!done) return null;
    const descStart = pos;
    const descEnd = descStart + size;
    if (descEnd > end) return null;
    let content: Uint8Array;
    if (tag === 0x03) {
      if (descEnd - descStart < 3) return null;
      const flags = bytes[descStart + 2];
      let nestedStart = descStart + 3;
      if (flags & 0x80) nestedStart += 2;
      if (flags & 0x40) {
        if (nestedStart >= descEnd) return null;
        nestedStart += 1 + bytes[nestedStart];
      }
      if (flags & 0x20) nestedStart += 2;
      if (nestedStart > descEnd) return null;
      const nested = normalizeEsdsDescriptors(bytes, nestedStart, descEnd);
      if (!nested) return null;
      content = concatBytes([bytes.slice(descStart, nestedStart), nested]);
    } else if (tag === 0x04) {
      // DecoderConfigDescriptor: 对象类型 + 流类型 + bufferSize(5B) 后是 max/avgBitrate(8B)，
      // 码率会随每集画面复杂度变化，不属于解码器初始化配置。
      if (descEnd - descStart < 13) return null;
      const nested = normalizeEsdsDescriptors(bytes, descStart + 13, descEnd);
      if (!nested) return null;
      content = concatBytes([bytes.slice(descStart, descStart + 5), nested]);
    } else {
      content = bytes.slice(descStart, descEnd);
    }
    parts.push(encodeEsdsDescriptor(tag, content));
    pos = descEnd;
  }
  return pos === end ? concatBytes(parts) : null;
}

function normalizeEsdsPayload(payload: Uint8Array): Uint8Array {
  if (payload.length < 5) return payload;
  const norm = normalizeEsdsDescriptors(payload, 4, payload.length);
  if (!norm) return payload;
  return concatBytes([payload.slice(0, 4), norm]);
}

function normalizeStsdForInit(bytes: Uint8Array, stsd: BoxInfo): Uint8Array | null {
  const payload = initFixedPayload(bytes, stsd);
  if (payload.length < 8) return null;
  const parts: Uint8Array[] = [payload.slice(0, 8)];
  let offset = stsd.start + stsd.headerSize + 8;
  while (offset + 8 <= stsd.end) {
    const entry = readBox(bytes, offset, stsd.end);
    if (!entry) return null;
    const isVisual = INIT_VISUAL_ENTRY_TYPES.has(entry.type);
    const isAudio = INIT_AUDIO_ENTRY_TYPES.has(entry.type);
    const headerFields = isVisual ? 78 : isAudio ? 28 : 0;
    let childStart = entry.start + entry.headerSize + headerFields;
    if (!isVisual && !isAudio) {
      // 未知 sample entry 无法区分固定头与子 box，保守纳入全部字节。
      initSigPush(parts, entry.type, bytes.subarray(entry.start + entry.headerSize, entry.end));
      offset = entry.end;
      continue;
    }
    if (childStart > entry.end) return null;
    initSigPush(parts, entry.type, bytes.subarray(entry.start + entry.headerSize, childStart));
    let childParts: Uint8Array[] = [];
    while (childStart + 8 <= entry.end) {
      const child = readBox(bytes, childStart, entry.end);
      if (!child) return null;
      if (!INIT_IGNORED_STSD_CHILDREN.has(child.type)) {
        const childPayload = bytes.subarray(child.start + child.headerSize, child.end);
        initSigPush(childParts, child.type, child.type === 'esds' ? normalizeEsdsPayload(childPayload) : childPayload);
      }
      childStart = child.end;
    }
    if (childStart !== entry.end) return null;
    parts.push(initSigConcat(childParts));
    offset = entry.end;
  }
  if (offset !== stsd.end) return null;
  return initSigConcat(parts);
}

function normalizeTrakForInit(bytes: Uint8Array, trak: BoxInfo): Uint8Array | null {
  const tkhd = findChild(bytes, trak.start + trak.headerSize, trak.end, 'tkhd');
  const mdia = findChild(bytes, trak.start + trak.headerSize, trak.end, 'mdia');
  if (!tkhd || !mdia) return null;
  const tkhdPayload = initFixedPayload(bytes, tkhd);
  if (tkhdPayload.length < 84) return null;
  const tkhdVersion = tkhdPayload[0];
  const trackIdOffset = tkhdVersion === 1 ? 20 : 12;
  if (trackIdOffset + 4 > tkhdPayload.length) return null;
  const parts: Uint8Array[] = [];
  initSigPush(parts, 'tkhd', concatBytes([
    tkhdPayload.slice(0, 4),
    tkhdPayload.slice(trackIdOffset, trackIdOffset + 4),
    tkhdPayload.slice(tkhdPayload.length - 60),
  ]));
  const hdlr = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'hdlr');
  const mdhd = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'mdhd');
  const minf = findChild(bytes, mdia.start + mdia.headerSize, mdia.end, 'minf');
  if (!hdlr || !mdhd || !minf) return null;
  const hdlrPayload = initFixedPayload(bytes, hdlr);
  initSigPush(parts, 'hdlr', hdlrPayload.slice(0, 12));
  const mdhdPayload = initFixedPayload(bytes, mdhd);
  if (mdhdPayload.length < 24) return null;
  const mdhdVersion = mdhdPayload[0];
  const timescaleOffset = mdhdVersion === 1 ? 20 : 12;
  if (timescaleOffset + 4 > mdhdPayload.length) return null;
  initSigPush(parts, 'mdhd', concatBytes([
    mdhdPayload.slice(0, 4),
    mdhdPayload.slice(timescaleOffset, timescaleOffset + 4),
    mdhdPayload.slice(mdhdPayload.length - 4),
  ]));
  const stbl = findChild(bytes, minf.start + minf.headerSize, minf.end, 'stbl');
  const stsd = stbl ? findChild(bytes, stbl.start + stbl.headerSize, stbl.end, 'stsd') : null;
  const stsdNorm = stsd ? normalizeStsdForInit(bytes, stsd) : null;
  if (!stsdNorm) return null;
  initSigPush(parts, 'stsd', stsdNorm);
  return initSigConcat(parts);
}

function initCompatibilitySignature(bytes: Uint8Array): Uint8Array | null {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;
  const parts: Uint8Array[] = [];
  let moov: BoxInfo | null = null;
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const box = readBox(bytes, offset, bytes.length);
    if (!box) return null;
    if (box.type === 'ftyp') initSigPush(parts, 'ftyp', bytes.subarray(box.start + box.headerSize, box.end));
    else if (box.type === 'moov') moov = box;
    offset = box.end;
  }
  if (!moov) return null;
  let sawTrack = false;
  eachChild(bytes, moov.start + moov.headerSize, moov.end, (box) => {
    if (box.type === 'trak') {
      const norm = normalizeTrakForInit(bytes, box);
      if (!norm) return;
      sawTrack = true;
      initSigPush(parts, 'trak', norm);
    } else if (box.type === 'mvex') {
      eachChild(bytes, box.start + box.headerSize, box.end, (child) => {
        // trex 携带 trackId/默认样本描述；mehd 等时长字段不参与兼容判断。
        if (child.type === 'trex') {
          initSigPush(parts, 'trex', bytes.subarray(child.start + child.headerSize, child.end));
        }
      });
    }
  });
  if (!sawTrack) return null;
  return initSigConcat(parts);
}

/**
 * 判断两段 fMP4 init 是否可复用同一 SourceBuffer 已有的初始化段。
 * 只比较解码配置相关字段（ftyp、trak/tkhd 轨道与几何、mdhd timescale、hdlr、
 * stsd 子配置与 mvex/trex）；忽略每集都会变化的创建/修改/时长、edts/elst、
 * free/skip/padding、btrt 以及 esds 内 max/avgBitrate 码率字段。跨集跳过
 * 重复 init append，避免硬件解码器因同一配置被重新初始化而等待下一个关键帧。
 */
export function fmp4InitCompatible(a: Uint8Array, b: Uint8Array): boolean {
  if (!a || !b || a.length === 0 || b.length === 0) return false;
  const sigA = initCompatibilitySignature(a);
  const sigB = initCompatibilitySignature(b);
  if (!sigA || !sigB || sigA.length !== sigB.length) return false;
  for (let i = 0; i < sigA.length; i += 1) {
    if (sigA[i] !== sigB[i]) return false;
  }
  return true;
}

export function transcodeProgressPercent(seconds: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(seconds)) return 0;
  const fraction = Math.max(0, Math.min(1, seconds / duration));
  return Math.round(fraction * 100);
}
