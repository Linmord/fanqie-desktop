import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dramaAdaptationCategory,
  dramaSeasonLabelOf,
  nextDramaSeason,
  splitDramaAdaptationLayout,
  visibleSeriesGroups,
} from '../src/services/dramaAdaptationGroups.ts';

function item(seriesId, title, order, relatedAlbumId = '') {
  return {
    seriesId,
    title,
    order,
    cover: '',
    episodeCount: 10,
    contentType: 0,
    relatedAlbumId,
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

test('同名第二季靠 related_album_id 区分，错误版本归其他改编，缺省第一季补进系列', () => {
  const layout = splitDramaAdaptationLayout([
    item('s1', '大明：我真不是万寿帝君', 0, 'album-main'),
    item('s2-wrong', '大明我真不是万寿帝君第二季', 1, 'album-other'),
    item('s2', '大明：我真不是万寿帝君第二季', 2, 'album-main'),
    item('s3', '大明：我真不是万寿帝君第三季', 3, 'album-main'),
    item('s4', '大明：我真不是万寿帝君第四季', 4, 'album-main'),
    item('s5', '大明：我真不是万寿帝君第五季', 5, 'album-main'),
  ]);
  assert.equal(layout.series.length, 1);
  assert.deepEqual(
    layout.series[0].items.map((entry) => entry.seriesId),
    ['s1', 's2', 's3', 's4', 's5'],
  );
  assert.deepEqual(layout.other.map((entry) => entry.seriesId), ['s2-wrong']);
  assert.equal(nextDramaSeason(layout, 's1')?.seriesId, 's2');
  assert.equal(nextDramaSeason(layout, 's2')?.seriesId, 's3');
  assert.equal(nextDramaSeason(layout, 's5'), undefined);
  assert.equal(nextDramaSeason(layout, 's2-wrong'), undefined);
});

test('同 album 的两季系列没有显式第一季时也能把无季号条目当第一季', () => {
  const layout = splitDramaAdaptationLayout([
    item('a1', '序列：吃神者', 0, 'album-a'),
    item('a2', '序列：吃神者第二季', 1, 'album-a'),
  ]);
  assert.deepEqual(layout.series[0].items.map((entry) => entry.seriesId), ['a1', 'a2']);
  assert.equal(nextDramaSeason(layout, 'a1')?.seriesId, 'a2');
});

test('visibleSeriesGroups 无原著系列时回退合集季分组，过滤当前季与听书并保持季序', () => {
  const nums = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一'];
  const albumItems = nums.map((num, index) => item(
    `s${index + 1}`,
    `算死仙第${num}季`,
    index,
    'album-suansixian',
  ));
  const albumLayout = splitDramaAdaptationLayout(albumItems);
  assert.equal(albumLayout.series.length, 1);
  assert.equal(albumLayout.series[0].items.length, 11);
  assert.equal(albumLayout.series[0].latestSeason, '第十一季');
  assert.deepEqual(
    albumLayout.series[0].items.map((entry) => entry.seriesId),
    nums.map((_, index) => `s${index + 1}`),
  );

  // 原著改编为空 → 用合集季分组兜底；过滤掉当前季，保留原有季序。
  const fallback = visibleSeriesGroups([], albumLayout.series, 's3');
  assert.equal(fallback.length, 1);
  assert.deepEqual(
    fallback[0].items.map((entry) => entry.seriesId),
    ['s1', 's2', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11'],
  );

  // 听书条目同样被过滤；整组只剩当前季/听书时隐藏该组。
  const withAudio = [{
    ...albumLayout.series[0],
    items: [
      albumLayout.series[0].items[0],
      { ...albumLayout.series[0].items[1], dramaType: '真人讲书' },
    ],
  }];
  const filteredAudio = visibleSeriesGroups([], withAudio, 's1');
  assert.deepEqual(filteredAudio, []);
  assert.equal(visibleSeriesGroups([], withAudio, 'other').length, 1);
  assert.deepEqual(
    visibleSeriesGroups([], withAudio, 'other')[0].items.map((entry) => entry.seriesId),
    ['s1'],
  );

  // 原著改编有内容时优先用原著，不回退合集。
  const adaptation = splitDramaAdaptationLayout([
    item('n1', '原著改编第一季', 0, 'album-novel'),
    item('n2', '原著改编第二季', 1, 'album-novel'),
  ]);
  const preferred = visibleSeriesGroups(adaptation.series, albumLayout.series, 's3');
  assert.equal(preferred.length, 1);
  assert.deepEqual(preferred[0].items.map((entry) => entry.seriesId), ['n1', 'n2']);
  // 原著组过滤后为空（只剩当前季与听书）时也会回退合集。
  const audioOnlyPreferred = [{
    ...adaptation.series[0],
    items: [
      adaptation.series[0].items[0],
      { ...adaptation.series[0].items[1], dramaType: '真人讲书' },
    ],
  }];
  const emptyPreferred = visibleSeriesGroups(audioOnlyPreferred, albumLayout.series, 'n1');
  assert.equal(emptyPreferred[0].base, '算死仙');
});

test('合集季号只在 label 字段时同样能分组排序，并支持百/零/〇/两', () => {
  assert.equal(dramaSeasonLabelOf({ title: '算死仙', label: '第一季' }), '第一季');
  assert.equal(dramaSeasonLabelOf({ title: '算死仙', label: '3' }), '第3季');
  assert.equal(dramaSeasonLabelOf({ title: '算死仙第三季', label: '第一季' }), '第三季');
  assert.equal(dramaSeasonLabelOf({ title: '算死仙', label: '热播' }), '');
  assert.equal(dramaSeasonLabelOf({ title: '算死仙', label: 'HD' }), '');

  const items = [
    { ...item('l200', '长寿剧', 0, 'alb-long'), label: '第两百季' },
    { ...item('l101', '长寿剧', 1, 'alb-long'), label: '第一百零一季' },
    { ...item('l11', '长寿剧', 2, 'alb-long'), label: '第十一季' },
    { ...item('l12', '长寿剧', 3, 'alb-long'), label: '第十二季' },
    { ...item('l201', '长寿剧', 4, 'alb-long'), label: '第两百零一季' },
  ];
  const layout = splitDramaAdaptationLayout(items);
  assert.equal(layout.series.length, 1);
  assert.deepEqual(
    layout.series[0].items.map((entry) => entry.seriesId),
    ['l11', 'l12', 'l101', 'l200', 'l201'],
  );
  assert.equal(layout.series[0].latestSeason, '第两百零一季');
});
