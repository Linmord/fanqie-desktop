import assert from 'node:assert/strict';
import test from 'node:test';

import {
  createUnitPace,
  estimateUnitEta,
  formatDownloadSpeed,
  formatEta,
  formatEtaShort,
  nextTransferSample,
  recordUnitDuration,
  taskSpeedText,
} from '../src/services/downloadMetrics.ts';

test('下载速度按字节差平滑计算并给出 MB/s 与预计剩余时间', () => {
  const total = 10 * 1024 * 1024;
  const first = nextTransferSample(undefined, {
    at: 1_000,
    bytes: 0,
    totalBytes: total,
    progress: 0,
  });
  const second = nextTransferSample(first, {
    at: 3_000,
    bytes: 2 * 1024 * 1024,
    totalBytes: total,
    progress: 20,
  });
  assert.ok(second.speedBps > 900 * 1024 && second.speedBps < 1100 * 1024);
  assert.ok(second.etaSec > 7 && second.etaSec < 9);
  assert.equal(formatDownloadSpeed(2 * 1024 * 1024), '2.0 MB/s');
  assert.equal(formatEta(65), '1 分 5 秒');
  assert.equal(formatEtaShort(65), '1:05');
  assert.equal(taskSpeedText(2 * 1024 * 1024, 65), '2.0 MB/s · 预计 1 分 5 秒');
});

test('总字节未知时退回进度速率估算，后端速度优先', () => {
  const first = nextTransferSample(undefined, { at: 1_000, progress: 10 });
  const second = nextTransferSample(first, { at: 3_000, progress: 30 });
  assert.ok(second.etaSec > 6 && second.etaSec < 8);
  const server = nextTransferSample(second, {
    at: 4_000,
    progress: 40,
    speedBps: 5 * 1024 * 1024,
  });
  assert.equal(server.speedBps, 5 * 1024 * 1024);
  assert.equal(formatDownloadSpeed(0), '');
  assert.equal(formatEta(0), '');
});

test('总体积未知且进度不足 1% 时仍能给出速度和剩余时间', () => {
  const first = nextTransferSample(undefined, {
    at: 1_000,
    bytes: 0,
    totalBytes: 0,
    progress: 0,
  });
  const second = nextTransferSample(first, {
    at: 2_000,
    bytes: 100 * 1024,
    totalBytes: 100 * 1024,
    progress: 0.5,
  });
  assert.ok(second.speedBps > 95 * 1024 && second.speedBps < 105 * 1024);
  assert.ok(second.etaSec > 190 && second.etaSec < 210);
  assert.equal(formatDownloadSpeed(second.speedBps), '100 KB/s');
});

test('听书 ETA 按单集平均耗时 × 剩余集数估算，不会压成当前集 1 秒', () => {
  let pace = createUnitPace();
  assert.equal(estimateUnitEta(pace, 1223, 0), 0);
  pace = recordUnitDuration(pace, 13);
  assert.equal(pace.avgUnitSec, 13);
  const mid = estimateUnitEta(pace, 1000, 0.5);
  assert.ok(mid > 12_980 && mid < 13_000);
  for (let i = 0; i < 20; i += 1) pace = recordUnitDuration(pace, 13);
  assert.ok(Math.abs(pace.avgUnitSec - 13) < 1e-9);
  const rest = estimateUnitEta(pace, 223, 0);
  assert.ok(rest > 2_800 && rest < 3_000);
  assert.equal(estimateUnitEta(pace, 1, 1), 0);
  assert.equal(estimateUnitEta(pace, 0, 0), 0);
});

test('长时间没有字节或进度推进时清掉衰减噪声，不再给出天文 ETA', () => {
  const total = 100 * 1024 * 1024;
  let sample = nextTransferSample(undefined, {
    at: 1_000,
    bytes: 0,
    totalBytes: total,
    progress: 10,
  });
  sample = nextTransferSample(sample, {
    at: 2_000,
    bytes: 20 * 1024 * 1024,
    totalBytes: total,
    progress: 20,
  });
  assert.ok(sample.speedBps > 0);
  assert.ok(sample.etaSec > 0 && sample.etaSec < 20);
  for (let i = 1; i <= 12; i += 1) {
    sample = nextTransferSample(sample, {
      at: 2_000 + i * 500,
      bytes: 20 * 1024 * 1024,
      totalBytes: total,
      progress: 20,
    });
  }
  assert.equal(sample.speedBps, 0);
  assert.equal(sample.etaSec, 0);
});

test('低速按 B/s 显示，长剩余时间按天显示', () => {
  assert.equal(formatDownloadSpeed(10), '10 B/s');
  assert.equal(formatDownloadSpeed(1536), '2 KB/s');
  assert.equal(formatEta(2 * 86_400 + 3 * 3600), '2 天 3 小时');
  assert.equal(formatEtaShort(2 * 86_400 + 3 * 3600), '2天3时');
});
