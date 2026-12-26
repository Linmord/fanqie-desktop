import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MAX_TRANSCODE_OOM_RETRIES,
  TRANSCODE_CORE_OPTIONS,
  TRANSCODE_CORE_STORAGE_KEY,
  formatTranscodeMemory,
  formatTranscodeOomError,
  isTranscodeOutOfMemoryError,
  normalizeTranscodeCorePreference,
  readTranscodeHardware,
  resolveAutoCoreTarget,
  resolveOomFallbackCores,
  resolveTranscodeCores,
  resolveTranscodeJobPlan,
  transcodeThreadPlan,
} from '../src/services/transcodeCores.ts';

test('设置项元数据与默认档位（normalize 持久化值）', () => {
  assert.equal(TRANSCODE_CORE_STORAGE_KEY, 'dramaTranscodeCores');
  assert.deepEqual(TRANSCODE_CORE_OPTIONS.map((o) => o.value), ['auto', '2', '4', '8']);
  assert.match(TRANSCODE_CORE_OPTIONS[0].label, /自动/);
  assert.match(TRANSCODE_CORE_OPTIONS[1].label, /节能.*2 核/);
  assert.match(TRANSCODE_CORE_OPTIONS[2].label, /均衡.*4 核/);
  assert.match(TRANSCODE_CORE_OPTIONS[3].label, /性能.*8 核/);

  assert.equal(normalizeTranscodeCorePreference(undefined), 'auto');
  assert.equal(normalizeTranscodeCorePreference(null), 'auto');
  assert.equal(normalizeTranscodeCorePreference(''), 'auto');
  assert.equal(normalizeTranscodeCorePreference('bogus'), 'auto');
  assert.equal(normalizeTranscodeCorePreference('auto'), 'auto');
  assert.equal(normalizeTranscodeCorePreference('2'), '2');
  assert.equal(normalizeTranscodeCorePreference(4), '4');
  assert.equal(normalizeTranscodeCorePreference(' 8 '), '8');
  assert.equal(normalizeTranscodeCorePreference('eco'), '2');
  assert.equal(normalizeTranscodeCorePreference('balanced'), '4');
  assert.equal(normalizeTranscodeCorePreference('performance'), '8');
  assert.equal(normalizeTranscodeCorePreference('6'), 'auto');
});

test('自动档映射：低配自动降档，绝不超过真实核数', () => {
  const cases = [
    // [hardwareConcurrency, deviceMemory, expected]
    [16, 4, 2],
    [16, 2, 2],
    [4, 8, 2],
    [4, 4, 2],
    [2, 8, 2],
    [1, 8, 1],
    [1, 2, 1],
    [8, 8, 4],
    [6, 8, 4],
    [10, 8, 6],
    [11, 8, 6],
    [12, 8, 8],
    [16, 8, 8],
    [16, 6, 4],
    [20, 8, 8],
    // deviceMemory 未知时按核数
    [16, undefined, 6],
    [12, undefined, 6],
    [10, undefined, 6],
    [9, undefined, 4],
    [8, undefined, 4],
    [4, undefined, 2],
    [3, undefined, 2],
    [2, undefined, 2],
    // hardwareConcurrency 未知：保守按 4 核
    [undefined, 8, 2],
    [undefined, undefined, 2],
  ];
  for (const [hc, dm, expected] of cases) {
    assert.equal(resolveTranscodeCores('auto', hc, dm), expected, `auto hc=${hc} dm=${dm}`);
    assert.equal(resolveAutoCoreTarget(hc, dm), expected, `auto target hc=${hc} dm=${dm}`);
  }
});

test('手动档：min(档位核数, 本机真实核数)，最低 1 核', () => {
  assert.equal(resolveTranscodeCores('2', 16, 8), 2);
  assert.equal(resolveTranscodeCores('2', 1, 8), 1);
  assert.equal(resolveTranscodeCores('2', 2, 8), 2);
  assert.equal(resolveTranscodeCores('4', 16, 8), 4);
  assert.equal(resolveTranscodeCores('4', 3, 8), 3);
  assert.equal(resolveTranscodeCores('8', 16, 8), 8);
  assert.equal(resolveTranscodeCores('8', 12, 8), 8);
  assert.equal(resolveTranscodeCores('8', 4, 8), 4);
  assert.equal(resolveTranscodeCores('8', 1, 8), 1);
  // 手动档不因低内存自动降档（由 OOM 兜底提示用户改自动/节能）
  assert.equal(resolveTranscodeCores('8', 16, 2), 8);
  // hardwareConcurrency 未知：沿用保守 4 核估算
  assert.equal(resolveTranscodeCores('8', undefined, undefined), 4);
  assert.equal(resolveTranscodeCores(8, 16, 8), 8);
});

test('线程分配沿用 threadPlan：2→1+1、4→2+2、6→3+3、8→4+4', () => {
  assert.deepEqual(transcodeThreadPlan(2), { decode: 1, encode: 1 });
  assert.deepEqual(transcodeThreadPlan(4), { decode: 2, encode: 2 });
  assert.deepEqual(transcodeThreadPlan(6), { decode: 3, encode: 3 });
  assert.deepEqual(transcodeThreadPlan(8), { decode: 4, encode: 4 });
  // 1 核最低下限仍是 1 解码 + 1 编码（worker 内 cores 下限 2）
  assert.deepEqual(transcodeThreadPlan(1), { decode: 1, encode: 1 });
  assert.deepEqual(transcodeThreadPlan(3), { decode: 1, encode: 2 });
  assert.deepEqual(transcodeThreadPlan(10), { decode: 4, encode: 6 });
  assert.deepEqual(transcodeThreadPlan(16), { decode: 7, encode: 9 });

  const auto = resolveTranscodeJobPlan('auto', 16, 8);
  assert.equal(auto.preference, 'auto');
  assert.equal(auto.isAuto, true);
  assert.equal(auto.targetCores, 8);
  assert.equal(auto.effectiveCores, 8);
  assert.equal(auto.decode, 4);
  assert.equal(auto.encode, 4);

  const balanced = resolveTranscodeJobPlan('4', 16, 8);
  assert.equal(balanced.isAuto, false);
  assert.equal(balanced.effectiveCores, 4);
  assert.equal(balanced.decode, 2);
  assert.equal(balanced.encode, 2);

  const lowHardware = resolveTranscodeJobPlan('8', 2, 8);
  assert.equal(lowHardware.effectiveCores, 2);
  assert.equal(lowHardware.decode, 1);
  assert.equal(lowHardware.encode, 1);
});

test('自动档 OOM 降档只重试一次；手动档不自动重试', () => {
  assert.equal(MAX_TRANSCODE_OOM_RETRIES, 1);
  const auto8 = resolveTranscodeJobPlan('auto', 16, 8);
  assert.equal(resolveOomFallbackCores(auto8), 2);
  const auto4 = resolveTranscodeJobPlan('auto', 8, 8);
  assert.equal(resolveOomFallbackCores(auto4), 2);
  const autoLow = resolveTranscodeJobPlan('auto', 4, 8);
  assert.equal(autoLow.effectiveCores, 2);
  assert.equal(resolveOomFallbackCores(autoLow), null);
  const autoOne = resolveTranscodeJobPlan('auto', 1, 8);
  assert.equal(autoOne.effectiveCores, 1);
  assert.equal(resolveOomFallbackCores(autoOne), null);
  assert.equal(
    resolveOomFallbackCores({ preference: 'auto', isAuto: true, effectiveCores: 2, logicalCores: 16 }),
    null,
  );
  const manual8 = resolveTranscodeJobPlan('8', 16, 8);
  assert.equal(resolveOomFallbackCores(manual8), null);
  const manual4 = resolveTranscodeJobPlan('4', 16, 8);
  assert.equal(resolveOomFallbackCores(manual4), null);
});

test('OOM 错误识别覆盖 -48 / -542398533 / ENOMEM / 文案，不误判普通错误', () => {
  const oom = [
    'WASM 转码失败 (-48)',
    'WASM 转码失败：设备内存不足，无法转码该 1080p VVC 分集 (-48) | Error: WASM 转码失败 (-48) / at runOffline',
    'WASM 转码失败 (-542398533)',
    'WASM 转码失败：设备内存不足，无法转码该 1080p VVC 分集 (-542398533)',
    'WASM 流式转码失败：设备内存不足，无法转码该 1080p VVC 分集 (-48)',
    'stream process: Out of memory (-48)',
    'RuntimeError: ENOMEM',
    'stream process: Out of memory (-542398533)',
    'bvc2 内存错误 (-48)',
    'ffmpeg exited (-542398533)',
    new Error('WASM 转码失败 (-48)'),
    new Error('设备内存不足，无法转码该 1080p VVC 分集'),
  ];
  for (const item of oom) {
    assert.equal(isTranscodeOutOfMemoryError(item), true, String(item));
  }
  const notOom = [
    '源片源获取失败 (404)',
    'WASM 转码失败 (-1)',
    'WASM 转码失败 (148)',
    '请求失败 (48)',
    'HTTP 48 (48)',
    '权限不足 (48)',
    '错误码 (-48)',
    'bvc2 worker failed',
    'network timeout',
    null,
    undefined,
  ];
  for (const item of notOom) {
    assert.equal(isTranscodeOutOfMemoryError(item), false, String(item));
  }
});

test('OOM 提示文案：自动/2 核给节能建议，手动档建议改自动或节能', () => {
  const autoText = formatTranscodeOomError({
    preference: 'auto',
    effectiveCores: 2,
  });
  assert.equal(
    autoText,
    '设备内存不足，无法转码该 1080p VVC 分集，可在设置中选节能档或下载较低清晰度',
  );
  const manualText = formatTranscodeOomError({
    preference: '8',
    effectiveCores: 8,
  });
  assert.match(manualText, /手动 8 核/);
  assert.match(manualText, /自动或节能档/);
  assert.match(manualText, /较低清晰度/);
  assert.match(formatTranscodeOomError({ preference: '4', effectiveCores: 4 }), /手动 4 核/);
});

test('本机硬件读取与内存文案', () => {
  assert.deepEqual(readTranscodeHardware({ hardwareConcurrency: 16, deviceMemory: 8 }), {
    logicalCores: 16,
    deviceMemoryGb: 8,
    reportedHardwareConcurrency: 16,
  });
  assert.deepEqual(readTranscodeHardware({ hardwareConcurrency: 8, deviceMemory: 4 }), {
    logicalCores: 8,
    deviceMemoryGb: 4,
    reportedHardwareConcurrency: 8,
  });
  assert.deepEqual(readTranscodeHardware({ hardwareConcurrency: 0, deviceMemory: 0 }), {
    logicalCores: 4,
    deviceMemoryGb: null,
    reportedHardwareConcurrency: null,
  });
  assert.deepEqual(readTranscodeHardware(null), {
    logicalCores: 4,
    deviceMemoryGb: null,
    reportedHardwareConcurrency: null,
  });
  assert.equal(formatTranscodeMemory(null), '内存未知');
  assert.equal(formatTranscodeMemory(8), '内存 ≥8 GB');
  assert.equal(formatTranscodeMemory(4), '内存约 4 GB');
});
