export interface TransferSample {
  at: number;
  bytes: number;
  totalBytes: number;
  progress: number;
  speedBps: number;
  etaSec: number;
  progressRate: number;
  /** 最近一次有字节 / 进度 / 服务端速度变化的时间，用来识别等待或转码等静默阶段 */
  activeAt: number;
}

export interface TransferInput {
  at?: number;
  bytes?: number;
  totalBytes?: number;
  progress: number;
  /** 后端已经算好的实时速度（短剧队列会给），没有时前端按字节差估算 */
  speedBps?: number;
}

export interface UnitPace {
  avgUnitSec: number;
  completedUnits: number;
}

export function createUnitPace(): UnitPace {
  return { avgUnitSec: 0, completedUnits: 0 };
}

/** 记录一个已完成单元（集/章）的耗时，滚动 EMA 平滑单集波动。 */
export function recordUnitDuration(pace: UnitPace, durationSec: number): UnitPace {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return pace;
  const sample = Math.max(0.05, durationSec);
  const avgUnitSec = pace.avgUnitSec > 0
    ? pace.avgUnitSec * 0.6 + sample * 0.4
    : sample;
  return { avgUnitSec, completedUnits: pace.completedUnits + 1 };
}

/** 按「剩余单元数 × 单元平均耗时」估算 ETA；当前单元按 fraction 折算。 */
export function estimateUnitEta(
  pace: UnitPace,
  remainingUnits: number,
  currentFraction = 0,
): number {
  if (!pace || !Number.isFinite(pace.avgUnitSec) || pace.avgUnitSec <= 0) return 0;
  const remaining = Number.isFinite(remainingUnits) ? Math.max(0, remainingUnits) : 0;
  const fraction = Number.isFinite(currentFraction)
    ? Math.min(1, Math.max(0, currentFraction))
    : 0;
  const work = Math.max(0, remaining - fraction);
  return work > 0 ? pace.avgUnitSec * work : 0;
}

const clampProgress = (value: number) => {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, value));
};

const MIN_SPEED_BPS = 64;
const MIN_PROGRESS_RATE = 1e-4;
const STALL_RESET_MS = 3000;

/**
 * 给下载任务算一个稳定的速度与剩余时间。
 *
 * 字节增长优先用来算 MB/s；字节总数未知（正文/漫画按章节进度）时退回
 * 「百分比推进速率」来算 ETA。下载阶段切到解密准备时 progress 仍单调增长，
 * 所以不会出现进度倒退导致 ETA 乱跳。
 */
export function nextTransferSample(prev: TransferSample | undefined, input: TransferInput): TransferSample {
  const at = input.at ?? Date.now();
  const bytes = Math.max(0, Number.isFinite(input.bytes) ? Number(input.bytes) : 0);
  const totalBytes = Math.max(bytes, Number.isFinite(input.totalBytes) ? Number(input.totalBytes) : 0);
  const progress = clampProgress(input.progress);
  const serverSpeed = Number.isFinite(input.speedBps) ? Math.max(0, Number(input.speedBps)) : 0;

  if (!prev) {
    const initialSpeed = serverSpeed > 0
      ? serverSpeed
      : 0;
    const etaSec = progress >= 100
      ? 0
      : initialSpeed > 0 && totalBytes > bytes
        ? (totalBytes - bytes) / initialSpeed
        : 0;
    return { at, bytes, totalBytes, progress, speedBps: initialSpeed, etaSec, progressRate: 0, activeAt: at };
  }

  const dt = (at - prev.at) / 1000;
  let speedBps = prev.speedBps;
  let progressRate = prev.progressRate;
  let activeAt = prev.activeAt ?? prev.at;

  if (bytes > prev.bytes || progress > prev.progress || serverSpeed > 0) {
    activeAt = at;
  }

  if (dt >= 0.15) {
    if (serverSpeed > 0) {
      speedBps = serverSpeed;
    } else if (bytes >= prev.bytes) {
      const delta = bytes - prev.bytes;
      if (delta > 0) {
        const instant = delta / dt;
        speedBps = prev.speedBps > 0 ? prev.speedBps * 0.55 + instant * 0.45 : instant;
      } else {
        speedBps = prev.speedBps * 0.65;
      }
    } else {
      speedBps = 0;
    }

    if (progress >= prev.progress && progress < 100) {
      const delta = progress - prev.progress;
      if (delta > 0) {
        const instant = delta / dt;
        progressRate = prev.progressRate > 0 ? prev.progressRate * 0.55 + instant * 0.45 : instant;
      } else {
        progressRate = prev.progressRate * 0.75;
      }
    } else if (progress >= 100) {
      progressRate = 0;
    }
  }

  if (!Number.isFinite(speedBps) || speedBps < MIN_SPEED_BPS) speedBps = 0;
  if (!Number.isFinite(progressRate) || progressRate < MIN_PROGRESS_RATE) progressRate = 0;

  // 等后端准备 / 转码时既没有新字节也没有进度推进，衰减出的极小速率会把
  // ETA 撑成几万小时；静默超过阈值就按“暂不可估”归零，恢复推进后再重算。
  if (at - activeAt >= STALL_RESET_MS) {
    speedBps = 0;
    progressRate = 0;
  }

  let etaSec = 0;
  if (progress < 100) {
    if (speedBps > 0 && totalBytes > bytes) {
      etaSec = (totalBytes - bytes) / speedBps;
    } else if (progressRate > 0) {
      etaSec = (100 - progress) / progressRate;
    }
    if (!Number.isFinite(etaSec) || etaSec < 0) etaSec = 0;
  }

  return { at, bytes, totalBytes, progress, speedBps, etaSec, progressRate, activeAt };
}

export function formatDownloadSpeed(bps: number | undefined): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.max(1, Math.round(bps / 1024))} KB/s`;
  return `${Math.max(1, Math.round(bps))} B/s`;
}

export function formatEta(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 1) return '不到 1 秒';
  const total = Math.ceil(seconds);
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const sec = total % 60;
  if (minutes < 60) return sec ? `${minutes} 分 ${sec} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours ? `${days} 天 ${remHours} 小时` : `${days} 天`;
  }
  return mins ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
}

export function formatEtaShort(seconds: number | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.ceil(seconds);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const sec = total % 60;
  if (minutes < 60) return `${minutes}:${String(sec).padStart(2, '0')}`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    return remHours ? `${days}天${remHours}时` : `${days}天`;
  }
  return `${hours}:${String(minutes % 60).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function formatBytes(bytes: number | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function taskSpeedText(speedBps: number | undefined, etaSec: number | undefined): string {
  const speed = formatDownloadSpeed(speedBps);
  const eta = formatEta(etaSec);
  if (speed && eta) return `${speed} · 预计 ${eta}`;
  if (speed) return speed;
  if (eta) return `预计 ${eta}`;
  return '';
}

export function dramaOverallPercent(terminal: number, activePercent: number, total: number): number {
  if (total <= 0) return 0;
  if (terminal >= total) return 100;
  return Math.min(99, Math.round(((terminal + activePercent / 100) / total) * 100));
}
