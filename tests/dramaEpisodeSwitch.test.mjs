import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyOptimisticEpisodeData,
  isCurrentEpisodeSwitch,
  mergeEpisodeMetadata,
} from '../src/services/dramaEpisodeSwitch.ts';

function makeData(videoId = 'vid-1', index = 1) {
  return {
    seriesId: 'series-1',
    title: '测试剧',
    intro: '',
    cover: '',
    status: '连载中',
    episodeCount: 3,
    playCount: 0,
    followCount: 0,
    rightText: '',
    episodes: [
      { videoId: 'vid-1', index: 1, title: '第1集', duration: 60, needUnlock: false },
      { videoId: 'vid-2', index: 2, title: '第2集', duration: 60, needUnlock: false },
      { videoId: 'vid-3', index: 3, title: '第3集', duration: 60, needUnlock: false },
    ],
    index,
    videoId,
    playUrl: `/drama-stream/${videoId}`,
    backupUrl: 'https://backup/old.mp4',
    expireAt: 123,
    width: 1080,
    height: 1920,
    resolutions: [
      { label: '720p', width: 720, height: 1280, bitrate: 1, codec: 'bytevc1', default: true, url: '' },
    ],
    defaultResolution: '720p',
  };
}

test('乐观切集立即更新 videoId/集号并生成带 hevc 的流地址', () => {
  const current = makeData();
  const next = applyOptimisticEpisodeData(current, 'vid-3', '720p', true);
  assert.equal(next.videoId, 'vid-3');
  assert.equal(next.index, 3);
  assert.equal(next.playUrl, '/drama-stream/vid-3?q=720p&hevc=0');
  assert.equal(next.backupUrl, '');
  assert.equal(next.expireAt, 0);
  // 清晰度元数据先沿用当前剧的，等 RPC 回来再合并
  assert.deepEqual(next.resolutions, current.resolutions);
  // 不改写原对象
  assert.equal(current.videoId, 'vid-1');
  const offline = applyOptimisticEpisodeData(current, 'vid-2', '', false);
  assert.equal(offline.playUrl, '/drama-stream/vid-2');
  assert.equal(offline.index, 2);
});

test('连点切集竞态：只有最新请求且目标仍是当前集才允许落地', () => {
  // 先点第 3 集（seq=1），200ms 内又点第 5 集（seq=2）
  assert.equal(isCurrentEpisodeSwitch(1, 2, 'vid-3', 'vid-5'), false);
  assert.equal(isCurrentEpisodeSwitch(2, 2, 'vid-5', 'vid-5'), true);
  // 画面已被其他流程改走
  assert.equal(isCurrentEpisodeSwitch(2, 2, 'vid-5', 'vid-6'), false);
  assert.equal(isCurrentEpisodeSwitch(2, 2, '', ''), false);
});

test('RPC 返回只合并元数据，不改变已锁定流目标与播放地址', () => {
  const current = applyOptimisticEpisodeData(makeData(), 'vid-2', '720p', true);
  const response = {
    ...makeData('vid-2', 2),
    playUrl: '/drama-stream/vid-2?q=720p&hevc=0',
    backupUrl: 'https://backup/new.mp4',
    expireAt: 456,
    episodes: [...makeData().episodes, { videoId: 'vid-4', index: 4, title: '第4集', duration: 60, needUnlock: false }],
    resolutions: [
      { label: '1080p', width: 1080, height: 1920, bitrate: 2, codec: 'bytevc2', default: true, url: '' },
    ],
    defaultResolution: '1080p',
  };
  const merged = mergeEpisodeMetadata(current, 'vid-2', response);
  assert.equal(merged.videoId, 'vid-2');
  assert.equal(merged.index, 2);
  assert.equal(merged.playUrl, current.playUrl);
  assert.equal(merged.backupUrl, 'https://backup/new.mp4');
  assert.equal(merged.expireAt, 456);
  assert.equal(merged.episodes.length, 4);
  assert.equal(merged.resolutions[0].label, '1080p');

  // 用户已经切到别的集：旧 RPC 结果不合并
  const movedOn = makeData('vid-3', 3);
  assert.equal(mergeEpisodeMetadata(movedOn, 'vid-2', response), movedOn);
  assert.equal(mergeEpisodeMetadata(null, 'vid-2', response), null);

  // 后端返回了别的 videoId：仍保留当前乐观目标，避免意外二次切集
  const other = mergeEpisodeMetadata(current, 'vid-2', { ...response, videoId: 'vid-9', index: 9 });
  assert.equal(other.videoId, 'vid-2');
  assert.equal(other.index, 2);
  assert.equal(other.playUrl, current.playUrl);
  assert.equal(other.backupUrl, current.backupUrl);
});
