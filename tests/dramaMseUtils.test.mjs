import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Fmp4BoxSplitter,
  STREAM_HIGH_WATER_SEC,
  fmp4InitCompatible,
  STREAM_LOW_WATER_SEC,
  bufferedAheadSeconds,
  bufferedEndSeconds,
  isTimeBuffered,
  nextStreamFlowState,
  offsetFmp4Tfdt,
  parseFmp4InitInfo,
  parseFmp4TrackTimescales,
  parseFmp4TrackTimescalesDetailed,
  transcodeProgressPercent,
} from '../src/services/dramaMseUtils.ts';

function u32(value) {
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

function ascii(text) {
  return new TextEncoder().encode(text);
}

function concat(parts) {
  let total = 0;
  for (const part of parts) total += part.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function box(type, ...payloadParts) {
  const payload = concat(payloadParts);
  return concat([u32(8 + payload.length), ascii(type), payload]);
}

function makeInit({ withAudio = true, profile = [0x64, 0x00, 0x28] } = {}) {
  const avcC = box('avcC', new Uint8Array([1, profile[0], profile[1], profile[2], 0xff, 0xe0, 0x00]));
  const visualHeader = new Uint8Array(78);
  const avc1 = box('avc1', visualHeader, avcC);
  const entries = [avc1];
  if (withAudio) entries.push(box('mp4a', new Uint8Array(28)));
  const stsd = box('stsd', new Uint8Array(4), u32(entries.length), ...entries);
  const stbl = box('stbl', stsd);
  const minf = box('minf', stbl);
  const mdia = box('mdia', minf);
  const trak = box('trak', mdia);
  const moov = box('moov', trak);
  const ftyp = box('ftyp', ascii('isom'), u32(0), ascii('isomavc1'));
  return concat([ftyp, moov]);
}

function makeFragments(count) {
  const parts = [];
  for (let i = 0; i < count; i += 1) {
    const moof = box('moof', new Uint8Array(16).fill(i + 1));
    const mdat = box('mdat', new Uint8Array(40).fill(i + 1));
    parts.push(concat([moof, mdat]));
  }
  return concat(parts);
}

test('parseFmp4InitInfo 从 avcC 真实字节生成 MIME codec', () => {
  const info = parseFmp4InitInfo(makeInit({ profile: [0x64, 0x00, 0x28] }));
  assert.equal(info.videoCodec, 'avc1.640028');
  assert.equal(info.audioCodec, 'mp4a.40.2');
  assert.equal(info.mimeCodec, 'video/mp4; codecs="avc1.640028, mp4a.40.2"');
  assert.equal(info.hasAudio, true);

  const main = parseFmp4InitInfo(makeInit({ withAudio: false, profile: [0x4d, 0x40, 0x1f] }));
  assert.equal(main.videoCodec, 'avc1.4d401f');
  assert.equal(main.hasAudio, false);
  assert.equal(main.mimeCodec, 'video/mp4; codecs="avc1.4d401f"');
  assert.equal(main.audioCodec, null);
});

test('Fmp4BoxSplitter 任意切块都能切出完整 init 与 moof+mdat 段', () => {
  const init = makeInit();
  const media = makeFragments(3);
  const stream = concat([init, media]);
  const splitter = new Fmp4BoxSplitter();
  const chunks = [];
  for (let i = 0; i < stream.length; i += 7) {
    chunks.push(...splitter.push(stream.slice(i, i + 7)));
  }
  assert.equal(splitter.bufferedBytes, 0);
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0].kind, 'init');
  assert.deepEqual(chunks[0].bytes, init);
  let expectedOffset = init.length;
  for (let i = 1; i < 4; i += 1) {
    const result = chunks[i];
    assert.equal(result.kind, 'segment');
    const bytes = result.bytes;
    const moofSize = new DataView(bytes.buffer, bytes.byteOffset, 8).getUint32(0);
    assert.equal(String.fromCharCode(...bytes.slice(4, 8)), 'moof');
    const mdatSize = new DataView(bytes.buffer, bytes.byteOffset + moofSize, 8).getUint32(0);
    assert.equal(String.fromCharCode(...bytes.slice(moofSize + 4, moofSize + 8)), 'mdat');
    assert.equal(bytes.length, moofSize + mdatSize);
    assert.deepEqual(bytes, media.slice(expectedOffset - init.length, expectedOffset - init.length + bytes.length));
    expectedOffset += bytes.length;
  }
  assert.equal(expectedOffset, stream.length);
});

test('Fmp4BoxSplitter 不完整 box 留在缓冲里不提前发出', () => {
  const init = makeInit();
  const media = makeFragments(1);
  const splitter = new Fmp4BoxSplitter();
  assert.deepEqual(splitter.push(init), [{ kind: 'init', bytes: init }]);
  assert.deepEqual(splitter.push(media.slice(0, 12)), []);
  assert.equal(splitter.bufferedBytes, 12);
  assert.deepEqual(splitter.push(media.slice(12, 40)), []);
  assert.equal(splitter.bufferedBytes, 16);
  const rest = splitter.push(media.slice(40));
  assert.equal(rest.length, 1);
  assert.equal(rest[0].kind, 'segment');
  assert.deepEqual(rest[0].bytes, media);
  assert.equal(splitter.bufferedBytes, 0);
});

test('背压滞回阈值：>20s 暂停，<8s 恢复', () => {
  assert.equal(STREAM_HIGH_WATER_SEC, 20);
  assert.equal(STREAM_LOW_WATER_SEC, 8);
  assert.equal(nextStreamFlowState(false, 0), null);
  assert.equal(nextStreamFlowState(false, 20), null);
  assert.equal(nextStreamFlowState(false, 20.01), 'pause');
  assert.equal(nextStreamFlowState(true, 20), null);
  assert.equal(nextStreamFlowState(true, 8), null);
  assert.equal(nextStreamFlowState(true, 7.99), 'resume');
  assert.equal(nextStreamFlowState(false, Number.NaN), null);
});

test('buffered 区间工具与进度百分比', () => {
  const ranges = {
    length: 2,
    start: (i) => (i === 0 ? 0 : 10),
    end: (i) => (i === 0 ? 4 : 16),
  };
  assert.equal(bufferedEndSeconds(ranges), 16);
  assert.equal(bufferedEndSeconds(null), 0);
  assert.equal(bufferedAheadSeconds(ranges, 5), 11);
  assert.equal(bufferedAheadSeconds(ranges, 20), 0);
  assert.equal(isTimeBuffered(ranges, 2), true);
  assert.equal(isTimeBuffered(ranges, 4), false);
  assert.equal(isTimeBuffered(ranges, 12), true);
  assert.equal(isTimeBuffered(ranges, 16), false);
  assert.equal(isTimeBuffered(ranges, 7), false);
  assert.equal(transcodeProgressPercent(6, 12), 50);
  assert.equal(transcodeProgressPercent(0, 0), 0);
  assert.equal(transcodeProgressPercent(20, 12), 100);
});


function u64(value) {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, BigInt(value), false);
  return out;
}

function readBoxType(bytes, offset) {
  return String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
}

function readBoxSize(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
}

function makeTrak({ trackId, timescale, handler, sampleEntry }) {
  // tkhd v0: version+flags(4) creation(4) modification(4) trackId(4) ... 补齐 24 字节 payload
  const tkhd = box('tkhd', new Uint8Array(4), u32(0), u32(0), u32(trackId), new Uint8Array(8));
  // mdhd v0: version+flags(4) creation(4) modification(4) timescale(4) duration(4)
  const mdhd = box('mdhd', new Uint8Array(4), u32(0), u32(0), u32(timescale), u32(0));
  // hdlr: version+flags(4) pre_defined(4) handler_type(4) reserved(12) name
  const hdlr = box('hdlr', new Uint8Array(4), u32(0), ascii(handler), new Uint8Array(12), new Uint8Array([0]));
  const stsd = box('stsd', new Uint8Array(4), u32(1), box(sampleEntry, new Uint8Array(16)));
  const stbl = box('stbl', stsd);
  const minf = box('minf', stbl);
  const mdia = box('mdia', mdhd, hdlr, minf);
  return box('trak', tkhd, mdia);
}

function makeTrackedInit({ videoTimescale = 90000, audioTimescale = 48000 } = {}) {
  const ftyp = box('ftyp', ascii('isom'), u32(0), ascii('isom'));
  const video = makeTrak({ trackId: 1, timescale: videoTimescale, handler: 'vide', sampleEntry: 'avc1' });
  const audio = makeTrak({ trackId: 2, timescale: audioTimescale, handler: 'soun', sampleEntry: 'mp4a' });
  return concat([ftyp, box('moov', video, audio)]);
}

function makeTfdtV0(value) {
  return box('tfdt', new Uint8Array([0, 0, 0, 0]), u32(value));
}

function makeTfdtV1(value) {
  return box('tfdt', new Uint8Array([1, 0, 0, 0]), u64(value));
}

function makeTraf(trackId, tfdtBox, extra = new Uint8Array(0)) {
  const tfhd = box('tfhd', new Uint8Array([0, 0, 0, 0]), u32(trackId));
  return box('traf', tfhd, tfdtBox, extra);
}

function makeMoofSegment(trafs, mdatFill = 0x5a) {
  return concat([box('moof', ...trafs), box('mdat', new Uint8Array(32).fill(mdatFill))]);
}

function findChildBox(bytes, parentStart, parentSize, type) {
  const end = parentStart + parentSize;
  let offset = parentStart;
  while (offset + 8 <= end) {
    const size = readBoxSize(bytes, offset);
    if (size < 8) break;
    if (readBoxType(bytes, offset) === type) return { offset, size };
    offset += size;
  }
  return null;
}

function readTfdt(bytes, moofOffset) {
  const moofSize = readBoxSize(bytes, moofOffset);
  let offset = moofOffset + 8;
  while (offset < moofOffset + moofSize) {
    const size = readBoxSize(bytes, offset);
    const type = readBoxType(bytes, offset);
    if (type === 'traf') {
      const tfdt = findChildBox(bytes, offset, size, 'tfdt');
      if (tfdt) {
        const payload = tfdt.offset + 8;
        const version = bytes[payload];
        if (version === 1) {
          return { version, value: new DataView(bytes.buffer, bytes.byteOffset + payload + 4, 8).getBigUint64(0, false), size: tfdt.size };
        }
        return { version, value: new DataView(bytes.buffer, bytes.byteOffset + payload + 4, 4).getUint32(0, false), size: tfdt.size };
      }
    }
    offset += size;
  }
  return null;
}

test('parseFmp4TrackTimescales 解析每轨 trackId/kind/timescale', () => {
  const init = makeTrackedInit({ videoTimescale: 90000, audioTimescale: 48000 });
  const detailed = parseFmp4TrackTimescalesDetailed(init);
  assert.equal(detailed.video, 90000);
  assert.equal(detailed.audio, 48000);
  assert.deepEqual(detailed.tracks, [
    { trackId: 1, kind: 'video', timescale: 90000 },
    { trackId: 2, kind: 'audio', timescale: 48000 },
  ]);
  assert.deepEqual(parseFmp4TrackTimescales(init), { video: 90000, audio: 48000 });

  const empty = box('ftyp', ascii('isom'), u32(0), ascii('isom'));
  assert.deepEqual(parseFmp4TrackTimescales(empty), { video: 0, audio: 0 });
});

test('offsetFmp4Tfdt 按各轨 timescale 平移 v0 tfdt，音视频互不影响', () => {
  const init = makeTrackedInit({ videoTimescale: 90000, audioTimescale: 48000 });
  const timescales = parseFmp4TrackTimescalesDetailed(init);
  const segment = makeMoofSegment([
    makeTraf(1, makeTfdtV0(1000)),
    makeTraf(2, makeTfdtV0(2000)),
  ]);
  const originalMdat = segment.slice(segment.length - 40);
  const shifted = offsetFmp4Tfdt(segment, 10, timescales);
  assert.notEqual(shifted, segment);
  // moof 大小不变，mdat 原样保留
  assert.equal(readBoxSize(shifted, 0), readBoxSize(segment, 0));
  assert.deepEqual(shifted.slice(shifted.length - 40), originalMdat);
  const moofSize = readBoxSize(shifted, 0);
  const traf1 = findChildBox(shifted, 8, moofSize - 8, 'traf');
  const traf2 = findChildBox(shifted, traf1.offset + traf1.size, moofSize - 8 - traf1.size, 'traf');
  assert.ok(traf2);
  // 直接按 traf 读 tfdt
  const readTrafTfdt = (bytes, traf) => {
    const tfdt = findChildBox(bytes, traf.offset + 8, traf.size - 8, 'tfdt');
    const payload = tfdt.offset + 8;
    return { version: bytes[payload], value: new DataView(bytes.buffer, bytes.byteOffset + payload + 4, 4).getUint32(0, false), size: tfdt.size };
  };
  assert.deepEqual(readTrafTfdt(shifted, traf1), { version: 0, value: 1000 + 900000, size: 16 });
  assert.deepEqual(readTrafTfdt(shifted, traf2), { version: 0, value: 2000 + 480000, size: 16 });
});

test('offsetFmp4Tfdt 支持 v1 64 位 tfdt 并保持 moof/traf 大小正确', () => {
  const init = makeTrackedInit();
  const timescales = parseFmp4TrackTimescalesDetailed(init);
  const segment = makeMoofSegment([
    makeTraf(1, makeTfdtV1(1000000000n)),
    makeTraf(2, makeTfdtV1(500000000n)),
  ]);
  const shifted = offsetFmp4Tfdt(segment, 12, timescales);
  const moofSize = readBoxSize(shifted, 0);
  assert.equal(moofSize, readBoxSize(segment, 0));
  const traf1 = findChildBox(shifted, 8, moofSize - 8, 'traf');
  const traf2 = findChildBox(shifted, traf1.offset + traf1.size, moofSize - 8 - traf1.size, 'traf');
  const tfdt1 = findChildBox(shifted, traf1.offset + 8, traf1.size - 8, 'tfdt');
  const tfdt2 = findChildBox(shifted, traf2.offset + 8, traf2.size - 8, 'tfdt');
  const readV1 = (bytes, boxInfo) => {
    const payload = boxInfo.offset + 8;
    assert.equal(bytes[payload], 1);
    return new DataView(bytes.buffer, bytes.byteOffset + payload + 4, 8).getBigUint64(0, false);
  };
  assert.equal(readV1(shifted, tfdt1), 1000000000n + 12n * 90000n);
  assert.equal(readV1(shifted, tfdt2), 500000000n + 12n * 48000n);
  assert.equal(tfdt1.size, 20);
});

test('offsetFmp4Tfdt v0 溢出时升级为 v1 并重建父 box 大小', () => {
  const init = makeTrackedInit({ videoTimescale: 1000, audioTimescale: 1000 });
  const timescales = parseFmp4TrackTimescalesDetailed(init);
  const old = 0xfffffff0;
  const segment = makeMoofSegment([makeTraf(1, makeTfdtV0(old))]);
  const shifted = offsetFmp4Tfdt(segment, 0.1, timescales); // +100 units → 溢出 32 位
  const oldMoof = readBoxSize(segment, 0);
  const newMoof = readBoxSize(shifted, 0);
  assert.equal(newMoof, oldMoof + 4);
  assert.equal(shifted.length, segment.length + 4);
  // traf 也要是新的更大尺寸
  const traf = findChildBox(shifted, 8, newMoof - 8, 'traf');
  assert.equal(traf.size, readBoxSize(shifted, 8));
  const tfdt = findChildBox(shifted, traf.offset + 8, traf.size - 8, 'tfdt');
  assert.equal(tfdt.size, 20);
  const payload = tfdt.offset + 8;
  assert.equal(shifted[payload], 1);
  assert.equal(new DataView(shifted.buffer, shifted.byteOffset + payload + 4, 8).getBigUint64(0, false), BigInt(old) + 100n);
  // mdat 原样跟在 moof 之后
  assert.equal(readBoxType(shifted, newMoof), 'mdat');
  assert.equal(readBoxSize(shifted, newMoof), readBoxSize(segment, oldMoof));
});

test('offsetFmp4Tfdt 缺省 timescales 兜底与 0/非法 delta 行为', () => {
  const segment = makeMoofSegment([makeTraf(1, makeTfdtV0(0))]);
  const shifted = offsetFmp4Tfdt(segment, 2, { video: 90000, audio: 48000 });
  const moofSize = readBoxSize(shifted, 0);
  const traf = findChildBox(shifted, 8, moofSize - 8, 'traf');
  const tfdt = findChildBox(shifted, traf.offset + 8, traf.size - 8, 'tfdt');
  assert.equal(new DataView(shifted.buffer, shifted.byteOffset + tfdt.offset + 12, 4).getUint32(0, false), 180000);
  const same = offsetFmp4Tfdt(segment, 0, { video: 90000, audio: 48000 });
  assert.deepEqual(same, segment);
  assert.notEqual(same, segment);
  const noTimescale = offsetFmp4Tfdt(makeMoofSegment([makeTraf(7, makeTfdtV0(5))]), 1.5);
  const nsMoof = readBoxSize(noTimescale, 0);
  const nsTraf = findChildBox(noTimescale, 8, nsMoof - 8, 'traf');
  const nsTfdt = findChildBox(noTimescale, nsTraf.offset + 8, nsTraf.size - 8, 'tfdt');
  assert.equal(new DataView(noTimescale.buffer, noTimescale.byteOffset + nsTfdt.offset + 12, 4).getUint32(0, false), 5 + 1500);
});

test('offsetFmp4Tfdt 保留 moof 内非 traf 子 box 与多片段', () => {
  const mfhd = box('mfhd', new Uint8Array([0, 0, 0, 0]), u32(1));
  const seg1 = concat([box('moof', mfhd, makeTraf(1, makeTfdtV0(10))), box('mdat', new Uint8Array(8).fill(1))]);
  const seg2 = concat([box('moof', mfhd, makeTraf(1, makeTfdtV0(20))), box('mdat', new Uint8Array(8).fill(2))]);
  const both = concat([seg1, seg2]);
  const shifted = offsetFmp4Tfdt(both, 4, { video: 1000, audio: 1000 });
  assert.equal(shifted.length, both.length);
  const moof1Size = readBoxSize(shifted, 0);
  assert.equal(readBoxType(shifted, 8), 'mfhd');
  const moof2Offset = moof1Size + 16;
  const moof2Size = readBoxSize(shifted, moof2Offset);
  const traf2 = findChildBox(shifted, moof2Offset + 8, moof2Size - 8, 'traf');
  const tfdt2 = findChildBox(shifted, traf2.offset + 8, traf2.size - 8, 'tfdt');
  assert.equal(new DataView(shifted.buffer, shifted.byteOffset + tfdt2.offset + 12, 4).getUint32(0, false), 20 + 4000);
  assert.equal(readBoxType(shifted, moof2Offset + moof2Size), 'mdat');
});

test('offsetFmp4Tfdt 极端负偏移钳制到 0 不回绕，Fmp4BoxSplitter 拒绝超大未闭合 box', () => {
  const seg = concat([box('moof', makeTraf(1, makeTfdtV0(10))), box('mdat', new Uint8Array(8).fill(1))]);
  const shifted = offsetFmp4Tfdt(seg, -100, { video: 1000, audio: 1000 });
  const traf = findChildBox(shifted, 8, readBoxSize(shifted, 0) - 8, 'traf');
  const tfdt = findChildBox(shifted, traf.offset + 8, traf.size - 8, 'tfdt');
  assert.equal(new DataView(shifted.buffer, shifted.byteOffset + tfdt.offset + 12, 4).getUint32(0, false), 0);

  const splitter = new Fmp4BoxSplitter();
  assert.throws(() => splitter.push(new Uint8Array(65 * 1024 * 1024)), /超出大小上限/);
});

function putU32(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function makeCompatTrak({
  trackId = 1,
  timescale = 15360,
  handler = 'vide',
  entry = 'avc1',
  config = [1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00],
  duration = 1000,
  bitrate = 100000,
  freeSize = 0,
  withEdts = false,
} = {}) {
  const tkhd = new Uint8Array(84);
  putU32(tkhd, 12, trackId);
  putU32(tkhd, 20, duration);
  putU32(tkhd, 76, 640 << 16);
  putU32(tkhd, 80, 360 << 16);
  const mdhd = new Uint8Array(24);
  putU32(mdhd, 12, timescale);
  putU32(mdhd, 16, duration);
  mdhd[22] = 0x55;
  mdhd[23] = 0xc4;
  const hdlr = new Uint8Array(20);
  hdlr.set(ascii(handler), 8);
  const configBox = entry === 'avc1'
    ? box('avcC', new Uint8Array(config))
    : box('esds', new Uint8Array(config));
  const sample = box(
    entry,
    new Uint8Array(entry === 'avc1' ? 78 : 28),
    box('free', new Uint8Array(freeSize)),
    box('btrt', u32(0), u32(bitrate), u32(bitrate)),
    configBox,
  );
  const stsd = box('stsd', new Uint8Array(4), u32(1), sample);
  const mdia = box('mdia', box('mdhd', mdhd), box('hdlr', hdlr), box('minf', box('stbl', stsd)));
  const prefix = withEdts ? [box('edts', box('elst', new Uint8Array(4), u32(1), u32(1000), u32(1024), u32(1 << 16)))] : [];
  return box('trak', box('tkhd', tkhd), ...prefix, mdia);
}

function makeEsdsPayload(bitrate) {
  const maxRate = bitrate >>> 0;
  const avgRate = Math.max(0, maxRate - 1000) >>> 0;
  return [
    0, 0, 0, 0,
    0x03, 0x19, 0x00, 0x02, 0x00,
    0x04, 0x14, 0x40, 0x15, 0x00, 0x00, 0x00,
    (maxRate >>> 24) & 0xff, (maxRate >>> 16) & 0xff, (maxRate >>> 8) & 0xff, maxRate & 0xff,
    (avgRate >>> 24) & 0xff, (avgRate >>> 16) & 0xff, (avgRate >>> 8) & 0xff, avgRate & 0xff,
    0x05, 0x02, 0x11, 0x90,
    0x06, 0x01, 0x02,
  ];
}

function makeCompatInit({
  audio = true,
  videoTimescale = 15360,
  audioTimescale = 44100,
  duration = 1000,
  videoConfig = [1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0x00],
  audioConfig = null,
  bitrate = 100000,
  freeSize = 0,
  withEdts = false,
  withTrex = true,
} = {}) {
  const video = makeCompatTrak({
    trackId: 1, timescale: videoTimescale, handler: 'vide', entry: 'avc1',
    config: videoConfig, duration, bitrate, freeSize, withEdts,
  });
  const tracks = [video];
  let trex = new Uint8Array(0);
  let trex2 = new Uint8Array(0);
  if (audio) {
    tracks.push(makeCompatTrak({
      trackId: 2, timescale: audioTimescale, handler: 'soun', entry: 'mp4a',
      config: audioConfig ?? makeEsdsPayload(bitrate), duration, bitrate, freeSize, withEdts,
    }));
    trex = box('trex', new Uint8Array(4), u32(2), u32(1), u32(0), u32(0));
    trex2 = u32(1);
  }
  const mvhd = box('mvhd', new Uint8Array(4), u32(0), u32(0), u32(1000), u32(duration));
  const mvex = withTrex ? box('mvex', box('trex', new Uint8Array(4), u32(1), u32(1), u32(0), u32(0)), audio ? trex : trex2) : new Uint8Array(0);
  const ftyp = box('ftyp', ascii('isom'), u32(0), ascii('isom'), ascii('iso6'), ascii('mp41'));
  return concat([ftyp, box('moov', mvhd, ...tracks, mvex)]);
}

test('fmp4InitCompatible 忽略每集时长/elst/填充/码率差异，保留解码配置差异', () => {
  const base = makeCompatInit();
  const nextEpisode = makeCompatInit({
    duration: 158640, bitrate: 880000, freeSize: 48, withEdts: true,
  });
  assert.equal(fmp4InitCompatible(base, base), true);
  assert.equal(fmp4InitCompatible(base, nextEpisode), true);
  assert.equal(fmp4InitCompatible(nextEpisode, base), true);

  assert.equal(fmp4InitCompatible(base, makeCompatInit({ videoConfig: [1, 0x4d, 0x40, 0x1f, 0xff, 0xe0, 0x00] })), false);
  assert.equal(fmp4InitCompatible(base, makeCompatInit({ audioConfig: [1, 2, 3, 5] })), false);
  assert.equal(fmp4InitCompatible(base, makeCompatInit({ videoTimescale: 12800 })), false);
  assert.equal(fmp4InitCompatible(base, makeCompatInit({ audioTimescale: 48000 })), false);
  assert.equal(fmp4InitCompatible(base, makeCompatInit({ audio: false })), false);
  assert.equal(fmp4InitCompatible(base, new Uint8Array(0)), false);
  assert.equal(fmp4InitCompatible(base, ascii('not-an-mp4')), false);
});
