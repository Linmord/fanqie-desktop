import { dramaStreamUrl } from './dramaQuality.ts';
import type { DramaPlay } from '@/types';

/**
 * 切集竞态校验：只有「最后一次发起的切集请求」且画面仍停在该目标集时，
 * 后到的 RPC 结果才允许合并元数据或触发失败回退。
 * 防止 200ms 内连点第 3 集、第 5 集时，先发但晚回的 RPC 把画面切回第 3 集。
 */
export function isCurrentEpisodeSwitch(
  requestSeq: number,
  latestSeq: number,
  targetVideoId: string,
  currentVideoId: string,
): boolean {
  return requestSeq === latestSeq && !!targetVideoId && targetVideoId === currentVideoId;
}

/**
 * 先本地乐观切换播放目标：用分集列表里的集号构造当前集数据并生成带 hevc 的流地址，
 * 不等待 dramaPlay RPC。resolutions 暂时沿用当前剧的元数据，等 RPC 回来再合并，
 * 避免清晰度菜单闪空，同时 playbackQuality 已由 streamChoice 锁定不会二次换源。
 */
export function applyOptimisticEpisodeData(
  current: DramaPlay,
  videoId: string,
  quality: string,
  online = true,
): DramaPlay {
  const episode = (current.episodes || []).find((item) => item.videoId === videoId);
  return {
    ...current,
    videoId,
    index: episode?.index ?? current.index,
    playUrl: dramaStreamUrl(videoId, quality, online),
    backupUrl: '',
    expireAt: 0,
  };
}

/**
 * 合并 dramaPlay 返回的元数据：只更新 `current` 仍是目标集时的数据，
 * 并保留已锁定的 videoId / 流地址目标，避免 RPC 返回导致同集二次 load。
 */
export function mergeEpisodeMetadata(
  current: DramaPlay | null,
  targetVideoId: string,
  response: DramaPlay,
): DramaPlay | null {
  if (!current || current.videoId !== targetVideoId) return current;
  const sameTarget = response.videoId === targetVideoId;
  return {
    ...response,
    videoId: targetVideoId,
    index: sameTarget ? (response.index || current.index) : current.index,
    playUrl: current.playUrl,
    backupUrl: sameTarget ? (response.backupUrl || '') : current.backupUrl,
    expireAt: sameTarget ? response.expireAt : current.expireAt,
  };
}
