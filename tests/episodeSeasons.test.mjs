import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearSelectionForSeason,
  currentSeasonIndex,
  downloadableSelectedEpisodes,
  downloadEpisodeState,
  downloadSelectionKey,
  episodePanelSeasons,
  seasonLabelFor,
  seasonScrollHint,
  seasonScrollStep,
  selectAllForSeason,
  selectedVideoIdsForSeason,
  toggleDownloadSelection,
} from '../src/services/episodeSeasons.ts';

test('单季 / 无分组不显示季条，至少 2 季才出季条', () => {
  assert.deepEqual(episodePanelSeasons(null), []);
  assert.deepEqual(episodePanelSeasons(undefined), []);
  assert.deepEqual(episodePanelSeasons([]), []);
  assert.deepEqual(episodePanelSeasons([{ seriesId: 's1', label: '第一季', title: '某剧第一季' }]), []);
  const two = episodePanelSeasons([
    { seriesId: 's1', label: '第一季', title: '某剧第一季' },
    { seriesId: 's2', label: '第二季', title: '某剧第二季' },
  ]);
  assert.equal(two.length, 2);
  assert.equal(two[0].label, '第一季');
});

test('重复 seriesId 去重，剩不到 2 季就不显示', () => {
  assert.deepEqual(episodePanelSeasons([
    { seriesId: 's1', label: '第一季', title: 'A' },
    { seriesId: 's1', label: '第一季', title: 'A' },
  ]), []);
  assert.deepEqual(episodePanelSeasons([
    { seriesId: '', label: '第一季', title: 'A' },
    { seriesId: 's2', label: '第二季', title: 'B' },
  ]), []);
});

test('角标优先用已有季名，没有季号时兜底第N季', () => {
  assert.equal(seasonLabelFor({ label: '第二季' }, 1), '第二季');
  assert.equal(seasonLabelFor({ label: '' }, 0), '第1季');
  assert.equal(seasonLabelFor({ label: '' }, 2), '第3季');
});

test('当前季下标按正在播的 seriesId 找，找不到兜底第一季', () => {
  const seasons = [{ seriesId: 's1' }, { seriesId: 's2' }, { seriesId: 's3' }];
  assert.equal(currentSeasonIndex(seasons, 's2'), 1);
  assert.equal(currentSeasonIndex(seasons, 's9'), 0);
  assert.equal(currentSeasonIndex(seasons, ''), 0);
  assert.equal(currentSeasonIndex([], 's1'), -1);
});

test('勾选按剧+集记，切季不串、切回恢复', () => {
  let selected = new Set();
  selected = toggleDownloadSelection(selected, 's1', 'v1');
  selected = toggleDownloadSelection(selected, 's1', 'v2');
  selected = toggleDownloadSelection(selected, 's2', 'v1'); // 同名 videoId 在另一季，互不影响
  assert.deepEqual([...selectedVideoIdsForSeason(selected, 's1')].sort(), ['v1', 'v2']);
  assert.deepEqual([...selectedVideoIdsForSeason(selected, 's2')], ['v1']);

  // 切季不清空：切走再切回，第一季勾选还在
  assert.deepEqual([...selectedVideoIdsForSeason(selected, 's1')].sort(), ['v1', 'v2']);

  // 再点一次第一季 v1 取消，v2 还在，第二季不受影响
  selected = toggleDownloadSelection(selected, 's1', 'v1');
  assert.deepEqual([...selectedVideoIdsForSeason(selected, 's1')], ['v2']);
  assert.deepEqual([...selectedVideoIdsForSeason(selected, 's2')], ['v1']);
});

test('下载任务只包含当前季勾选集，解锁集不入列', () => {
  const episodes = [
    { videoId: 'v1', index: 1 },
    { videoId: 'v2', index: 2, needUnlock: true },
    { videoId: 'v3', index: 3 },
  ];
  let selected = new Set();
  selected = toggleDownloadSelection(selected, 's1', 'v1');
  selected = toggleDownloadSelection(selected, 's1', 'v2');
  selected = toggleDownloadSelection(selected, 's1', 'v3');
  selected = toggleDownloadSelection(selected, 's2', 'v1');

  const s1 = downloadableSelectedEpisodes(episodes, selected, 's1');
  assert.deepEqual(s1.map((e) => e.videoId), ['v1', 'v3']);
  // 第二季分集表是另一份 episodes 时，只按第二季的表过滤
  const s2 = downloadableSelectedEpisodes([{ videoId: 'v1', index: 1 }], selected, 's2');
  assert.deepEqual(s2.map((e) => e.videoId), ['v1']);
});

test('下载集状态：已下载 / 失败 / 下载中 按优先级判定，各季不串', () => {
  assert.equal(downloadEpisodeState('v1', { cached: new Set(['v1']) }), 'cached');
  assert.equal(downloadEpisodeState('v2', { failedIds: ['v2'] }), 'failed');
  assert.equal(downloadEpisodeState('v3', { downloadingIds: ['v3'] }), 'downloading');
  assert.equal(downloadEpisodeState('v1', { cached: new Set(['v1']), failedIds: ['v1'] }), 'cached');
  assert.equal(downloadEpisodeState('v9', {}), 'idle');
});

test('全选 / 清空只作用当前季', () => {
  const eps1 = [{ videoId: 'v1' }, { videoId: 'v2', needUnlock: true }, { videoId: 'v3' }];
  let selected = selectAllForSeason(eps1, 's1', new Set(['v3']));
  assert.deepEqual([...selected].sort(), [downloadSelectionKey('s1', 'v1')]);

  selected = toggleDownloadSelection(selected, 's2', 'x1');
  const cleared = clearSelectionForSeason(selected, 's1');
  assert.deepEqual([...selectedVideoIdsForSeason(cleared, 's1')], []);
  assert.deepEqual([...selectedVideoIdsForSeason(cleared, 's2')], ['x1']);
});

test('季条指示器只在对应方向还有没显示的季时亮', () => {
  // 全装得下：两侧都不亮，也不占位
  assert.deepEqual(seasonScrollHint(0, 400, 400), { canLeft: false, canRight: false });
  // 装得下但内容略宽：只用容差判定，不因亚像素抖动亮箭头
  assert.deepEqual(seasonScrollHint(0, 400, 402), { canLeft: false, canRight: false });
  // 开头：只有右边亮
  assert.deepEqual(seasonScrollHint(0, 300, 620), { canLeft: false, canRight: true });
  // 中间：两侧都亮
  assert.deepEqual(seasonScrollHint(160, 300, 620), { canLeft: true, canRight: true });
  // 滚到末尾：只有左边亮
  assert.deepEqual(seasonScrollHint(320, 300, 620), { canLeft: true, canRight: false });
  // 末端的亚像素容差
  assert.deepEqual(seasonScrollHint(317, 300, 620), { canLeft: true, canRight: false });
  // 非法/负值兜底成全 0，不抛错
  assert.deepEqual(seasonScrollHint(Number.NaN, -10, Number.NaN), { canLeft: false, canRight: false });
});

test('季条翻页步长：一屏 72%，至少一个胶囊宽', () => {
  assert.equal(seasonScrollStep(300), 216);
  assert.equal(seasonScrollStep(600), 432);
  // 窄季条也至少挪过一个胶囊，点一下就有反应
  assert.equal(seasonScrollStep(80), 120);
  assert.equal(seasonScrollStep(80, 64), 64);
  assert.equal(seasonScrollStep(Number.NaN), 120);
});
