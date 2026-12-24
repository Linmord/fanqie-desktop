import assert from 'node:assert/strict';
import test from 'node:test';

import {
  Fmp4BoxSplitter,
  STREAM_HIGH_WATER_SEC,
  STREAM_LOW_WATER_SEC,
  bufferedAheadSeconds,
  bufferedEndSeconds,
  isTimeBuffered,
  nextStreamFlowState,
  parseFmp4InitInfo,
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
