import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dramaAdaptationCategory,
  nextDramaSeason,
  splitDramaAdaptationLayout,
} from '../src/services/dramaAdaptationGroups.ts';

function item(seriesId, title, order) {
  return {
    seriesId,
    title,
    order,
    cover: '',
    episodeCount: 10,
    contentType: 0,
    playable: true,
    isMain: false,
  };
}

test('系列剧按季分组，3D版和同名独立改编归入其他改编', () => {
  const layout = splitDramaAdaptationLayout([
    item('a', '序列：吃神者3D版', 0),
    item('b', '序列：吃神者', 1),
    item('c', '序列：吃神者第一季', 2),
    item('d', '序列：吃神者第二季', 3),
    item('e', '序列：吃神者第三季', 4),
  ]);
  assert.equal(layout.series.length, 1);
  assert.equal(layout.series[0].title, '序列：吃神者');
  assert.equal(layout.series[0].latestSeason, '第三季');
  assert.deepEqual(layout.series[0].items.map((entry) => entry.seriesId), ['c', 'd', 'e']);
  assert.deepEqual(layout.other.map((entry) => entry.seriesId), ['a', 'b']);
});

test('多季系列按季号排序，单季与其他书名分组', () => {
  const layout = splitDramaAdaptationLayout([
    item('a', '序列：吃神者年番第4季', 0),
    item('b', '序列：吃神者年番第一季', 1),
    item('c', '序列：吃神者年番第二季', 2),
    item('d', '吃神第一季', 3),
    item('e', '吃神第二季', 4),
  ]);
  assert.equal(layout.series.length, 2);
  assert.deepEqual(layout.series[0].items.map((entry) => entry.seriesId), ['b', 'c', 'a']);
  assert.deepEqual(layout.series[1].items.map((entry) => entry.seriesId), ['d', 'e']);
  assert.equal(layout.series[1].latestSeason, '第二季');
});

test('其他改编按漫剧、真人剧、AI剧、听书自动分类', () => {
  const kind = (extra) => dramaAdaptationCategory({ contentType: 0, videoPlatform: 0, videoCategory: '', dramaType: '', ...extra });
  assert.equal(kind({ contentType: 1004, videoPlatform: 3, videoCategory: '' }), 'comic');
  assert.equal(kind({ contentType: 1004, videoPlatform: 3, videoCategory: '', dramaType: 'AI剧' }), 'ai');
  assert.equal(kind({ contentType: 1004, videoPlatform: 3, videoCategory: 'ai_video', dramaType: 'AI剧' }), 'ai');
  assert.equal(kind({ contentType: 1002, videoPlatform: 3, dramaType: 'AI短剧' }), 'ai');
  assert.equal(kind({ contentType: 1007, videoPlatform: 3, dramaType: 'AI漫剧' }), 'ai');
  assert.equal(kind({ contentType: 1, videoPlatform: 1, dramaType: '真人剧' }), 'live');
  assert.equal(kind({ contentType: 1, videoPlatform: 0, dramaType: '真人讲书' }), 'audio');
  assert.equal(kind({ contentType: 0 }), '');
});

test('系列剧可按当前季找到下一季，最后一季没有下一季', () => {
  const layout = splitDramaAdaptationLayout([
    item('s1', '序列：吃神者第一季', 0),
    item('s2', '序列：吃神者第二季', 1),
    item('s3', '序列：吃神者第三季', 2),
    item('other', '序列：吃神者3D版', 3),
  ]);
  assert.equal(nextDramaSeason(layout, 's1')?.seriesId, 's2');
  assert.equal(nextDramaSeason(layout, 's2')?.seriesId, 's3');
  assert.equal(nextDramaSeason(layout, 's3'), undefined);
  assert.equal(nextDramaSeason(layout, 'other'), undefined);
});
