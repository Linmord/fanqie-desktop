import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseDramaSeasonsResponse,
  selectEpisodePanelSeasons,
  selectNextSeason,
  toAlbumSeasonItems,
} from '../src/services/dramaSeasons.ts';
import { splitDramaAdaptationLayout } from '../src/services/dramaAdaptationGroups.ts';

function season(seriesId, title, order, extra = {}) {
  return {
    seriesId,
    title,
    label: '',
    episodeCount: 80,
    cover: '',
    contentType: 0,
    videoPlatform: 0,
    videoCategory: '',
    dramaType: '',
    relatedAlbumId: 'album-1',
    playable: true,
    order,
    ...extra,
  };
}

function adaptation(seriesId, title, order, relatedAlbumId = '') {
  return {
    seriesId,
    title,
    order,
    cover: '',
    episodeCount: 10,
    contentType: 0,
    videoPlatform: 0,
    videoCategory: '',
    dramaType: '',
    relatedAlbumId,
    playable: true,
    isMain: false,
  };
}

function layoutOf(items) {
  return splitDramaAdaptationLayout(items);
}

test('parseDramaSeasonsResponse 容错：字符串 JSON、data 包裹、缺字段、非法 seasons', () => {
  const parsed = parseDramaSeasonsResponse(JSON.stringify({
    albumId: '7664482223499775000',
    currentOrder: 2,
    seriesIds: ['s1', 's2'],
    seasons: [
      { seriesId: 's1', title: '算死仙', label: '第一季', episodeCount: 12 },
      { seriesId: 's2', title: '算死仙第二季', episodeCount: '88', related_album_id: 'a1' },
      { title: '没有 seriesId 的脏数据' },
      { seriesId: 's1', title: '重复项' },
    ],
  }));
  assert.equal(parsed.albumId, '7664482223499775000');
  assert.equal(parsed.currentOrder, 2);
  assert.deepEqual(parsed.seriesIds, ['s1', 's2']);
  assert.equal(parsed.seasons.length, 2);
  assert.equal(parsed.seasons[0].label, '第一季');
  assert.equal(parsed.seasons[1].label, '第二季');
  assert.equal(parsed.seasons[1].episodeCount, 88);
  assert.equal(parsed.seasons[1].relatedAlbumId, 'a1');
  assert.equal(parsed.seasons[1].order, 1);

  const wrapped = parseDramaSeasonsResponse({
    data: { album_id: 'alb', seasons: [{ series_id: 'x', title: '某剧第一季' }] },
  });
  assert.equal(wrapped.albumId, 'alb');
  assert.equal(wrapped.seasons[0].seriesId, 'x');
  assert.equal(wrapped.seasons[0].label, '第一季');

  assert.deepEqual(parseDramaSeasonsResponse(null).seasons, []);
  assert.deepEqual(parseDramaSeasonsResponse('not json').seasons, []);
  assert.deepEqual(parseDramaSeasonsResponse({ seasons: 'oops' }).seasons, []);
  assert.deepEqual(parseDramaSeasonsResponse({}).seriesIds, []);
});

test('toAlbumSeasonItems 映射字段并按当前剧标记 isMain，少于 2 季返回空', () => {
  const res = parseDramaSeasonsResponse({
    albumId: 'alb-9',
    seasons: [
      season('s1', '算死仙', 0, { label: '第一季', relatedAlbumId: '' }),
      season('s2', '算死仙第二季', 1),
      season('s3', '算死仙第三季', 2, { playable: false }),
    ],
  });
  const items = toAlbumSeasonItems(res, 's2');
  assert.equal(items.length, 3);
  assert.equal(items[0].label, '第一季');
  assert.equal(items[0].relatedAlbumId, 'alb-9');
  assert.equal(items[0].isMain, false);
  assert.equal(items[1].isMain, true);
  assert.equal(items[1].label, '第二季');
  assert.equal(items[2].playable, false);
  assert.equal(items[2].order, 2);

  const single = toAlbumSeasonItems({ seasons: [season('only', '某剧第一季', 0)] }, 'only');
  assert.deepEqual(single, []);
  assert.deepEqual(toAlbumSeasonItems(null, 'x'), []);
});

test('无原著时 albumSeasonItems ≥2 直接生成季条，并可找到下一季', () => {
  const albumItems = toAlbumSeasonItems({
    albumId: 'alb',
    seasons: [
      season('s1', '算死仙第一季', 0),
      season('s2', '算死仙第二季', 1),
      season('s3', '算死仙第三季', 2),
    ],
  }, 's1');
  const emptyLayout = layoutOf([]);
  const list = selectEpisodePanelSeasons(albumItems, emptyLayout, 's1');
  assert.deepEqual(list.map((s) => s.seriesId), ['s1', 's2', 's3']);
  assert.deepEqual(list.map((s) => s.label), ['第一季', '第二季', '第三季']);
  assert.equal(selectNextSeason(albumItems, emptyLayout, 's1')?.seriesId, 's2');
  assert.equal(selectNextSeason(albumItems, emptyLayout, 's2')?.seriesId, 's3');
});

test('albumSeasonItems 优先于 seriesLayout（有原著时也以合集季顺序为准）', () => {
  const albumItems = toAlbumSeasonItems({
    albumId: 'alb',
    seasons: [
      season('a1', '序列：吃神者第一季', 0),
      season('a2', '序列：吃神者第二季', 1),
    ],
  }, 'a1');
  const layout = layoutOf([
    adaptation('a1', '序列：吃神者第一季', 0, 'alb'),
    adaptation('a2', '序列：吃神者第二季', 1, 'alb'),
    adaptation('a3', '序列：吃神者第三季', 2, 'alb'),
  ]);
  assert.deepEqual(selectEpisodePanelSeasons(albumItems, layout, 'a1').map((s) => s.seriesId), ['a1', 'a2']);
  assert.equal(selectNextSeason(albumItems, layout, 'a1')?.seriesId, 'a2');
});

test('合集最后一季 nextSeason 为 undefined，不循环跳回第一季', () => {
  const seasons = Array.from({ length: 11 }, (_, i) =>
    season(`s${i + 1}`, `算死仙第${i + 1}季`, i));
  const albumItems = toAlbumSeasonItems({ albumId: 'alb', seasons }, 's11');
  assert.equal(selectNextSeason(albumItems, layoutOf([]), 's11'), undefined);
  assert.equal(selectNextSeason(albumItems, layoutOf([]), 's10')?.seriesId, 's11');
  assert.equal(selectNextSeason(albumItems, layoutOf([]), 's1')?.seriesId, 's2');
});

test('albumSeasonItems 不足 2 个时回退原有 seriesLayout 的季条与下一季', () => {
  const layout = layoutOf([
    adaptation('n1', '吃神第一季', 0, 'alb'),
    adaptation('n2', '吃神第二季', 1, 'alb'),
  ]);
  const albumItems = toAlbumSeasonItems({ seasons: [season('n1', '吃神第一季', 0)] }, 'n1');
  assert.deepEqual(albumItems, []);
  assert.deepEqual(
    selectEpisodePanelSeasons(albumItems, layout, 'n1').map((s) => s.seriesId),
    ['n1', 'n2'],
  );
  assert.equal(selectNextSeason(albumItems, layout, 'n1')?.seriesId, 'n2');
  assert.equal(selectNextSeason(albumItems, layout, 'n2'), undefined);
});

test('当前剧不在 albumSeasonItems 列表中时不误用合集邻项跳转', () => {
  const albumItems = toAlbumSeasonItems({
    albumId: 'alb',
    seasons: [
      season('x1', '别的合集第一季', 0),
      season('x2', '别的合集第二季', 1),
    ],
  }, 'current');
  assert.deepEqual(selectEpisodePanelSeasons(albumItems, layoutOf([]), 'current'), []);
  assert.equal(selectNextSeason(albumItems, layoutOf([]), 'current'), undefined);

  const layout = layoutOf([
    adaptation('current', '某剧第一季', 0, 'other-album'),
    adaptation('next', '某剧第二季', 1, 'other-album'),
  ]);
  assert.deepEqual(
    selectEpisodePanelSeasons(albumItems, layout, 'current').map((s) => s.seriesId),
    ['current', 'next'],
  );
  assert.equal(selectNextSeason(albumItems, layout, 'current')?.seriesId, 'next');
});
