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

export function transcodeProgressPercent(seconds: number, duration: number): number {
  if (!(duration > 0) || !Number.isFinite(seconds)) return 0;
  const fraction = Math.max(0, Math.min(1, seconds / duration));
  return Math.round(fraction * 100);
}
