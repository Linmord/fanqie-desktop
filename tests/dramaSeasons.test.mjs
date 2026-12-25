import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DRAMA_SEASONS_CACHE_TTL_MS,
  DRAMA_SEASONS_SHORT_TTL_MS,
  clearDramaSeasonsCache,
  loadDramaSeasons,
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

test('toAlbumSeasonItems 用响应 albumId 兜底合并缺失/不一致 relatedAlbumId 的季', () => {
  const res = parseDramaSeasonsResponse({
    albumId: 'alb-merge',
    seasons: [
      season('m1', '算死仙第一季', 0, { relatedAlbumId: '' }),
      season('m2', '算死仙第二季', 1, { relatedAlbumId: 'legacy-x' }),
    ],
  });
  const items = toAlbumSeasonItems(res, 'm1');
  assert.deepEqual(items.map((entry) => entry.relatedAlbumId), ['alb-merge', 'alb-merge']);
  const layout = splitDramaAdaptationLayout(items);
  assert.equal(layout.series.length, 1);
  assert.deepEqual(layout.series[0].items.map((entry) => entry.seriesId), ['m1', 'm2']);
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

test('parseDramaSeasonsResponse 解析 partial 部分结果字段', () => {
  assert.equal(parseDramaSeasonsResponse({ seasons: [] }).partial, undefined);
  assert.equal(parseDramaSeasonsResponse({ partial: true, seasons: [] }).partial, true);
  assert.equal(parseDramaSeasonsResponse({ partial: 1, seasons: [] }).partial, true);
  assert.equal(parseDramaSeasonsResponse({ partial_failed: 'true', seasons: [] }).partial, true);
  assert.equal(parseDramaSeasonsResponse({ partial: false, seasons: [] }).partial, undefined);
});

test('前端合集季缓存：正常结果 TTL 3 分钟，过期重新拉取', async () => {
  clearDramaSeasonsCache('cache-ttl-normal');
  let now = 100000;
  let calls = 0;
  const opts = {
    now: () => now,
    load: async () => {
      calls += 1;
      return { seasons: [season('s1', '某剧第一季', 0), season('s2', '某剧第二季', 1)] };
    },
  };
  const p1 = loadDramaSeasons('cache-ttl-normal', opts);
  const p1Again = loadDramaSeasons('cache-ttl-normal', opts);
  assert.equal(p1Again, p1);
  await p1;
  assert.equal(calls, 1);
  // 3 分钟内命中缓存
  now += DRAMA_SEASONS_CACHE_TTL_MS - 1;
  assert.equal(loadDramaSeasons('cache-ttl-normal', opts), p1);
  // 过期后重新拉取
  now += 2;
  const p2 = loadDramaSeasons('cache-ttl-normal', opts);
  assert.notEqual(p2, p1);
  await p2;
  assert.equal(calls, 2);
});

test('前端合集季缓存：空结果/不足 2 季/partial 只缓存 5 秒，很快自愈', async () => {
  for (const scenario of ['empty', 'single', 'partial']) {
    const id = `cache-short-${scenario}`;
    clearDramaSeasonsCache(id);
    let now = 200000;
    let calls = 0;
    const opts = {
      now: () => now,
      load: async () => {
        calls += 1;
        if (scenario === 'empty') return { seasons: [] };
        if (scenario === 'single') return { seasons: [season('s1', '某剧第一季', 0)] };
        return {
          partial: true,
          seasons: [season('s1', '某剧第一季', 0), season('s2', '某剧第二季', 1)],
        };
      },
    };
    const first = await loadDramaSeasons(id, opts);
    assert.equal(calls, 1);
    assert.equal(first.partial === true, scenario === 'partial');
    // 5 秒内仍复用
    now += DRAMA_SEASONS_SHORT_TTL_MS - 1;
    await loadDramaSeasons(id, opts);
    assert.equal(calls, 1);
    // 超过 5 秒重新请求
    now += 2;
    await loadDramaSeasons(id, opts);
    assert.equal(calls, 2);
  }
});

test('前端合集季缓存：失败不缓存，账号切换清理后立即重拉', async () => {
  const id = 'cache-failure-clear';
  clearDramaSeasonsCache(id);
  let calls = 0;
  let shouldFail = true;
  const opts = {
    now: () => 300000,
    load: async () => {
      calls += 1;
      if (shouldFail) throw new Error('rpc failed');
      return { seasons: [season('s1', '某剧第一季', 0), season('s2', '某剧第二季', 1)] };
    },
  };
  await assert.rejects(() => loadDramaSeasons(id, opts), /rpc failed/);
  assert.equal(calls, 1);
  shouldFail = false;
  await loadDramaSeasons(id, opts);
  assert.equal(calls, 2);
  // 正常缓存命中不重复拉取
  await loadDramaSeasons(id, opts);
  assert.equal(calls, 2);
  // 清空（对应账号切换）后重新拉取
  clearDramaSeasonsCache();
  await loadDramaSeasons(id, opts);
  assert.equal(calls, 3);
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

test('真实合集季响应：分宗篇/折桂篇等无季号标题使用后端 label/order，当前剧可续下一季', () => {
  const rows = [
    ['m1', '魏家逆子成首辅分宗篇', '第一季'],
    ['m2', '魏家逆子成首辅折桂篇', '第二季'],
    ['m3', '魏家逆子成首辅第三季：翰林篇', '第三季'],
    ['m4', '魏家逆子成首辅第四季：春袍篇', '第四季'],
    ['m5', '魏家逆子成首辅第五季：党争篇', '第五季'],
    ['m6', '魏家逆子成首辅第六季：魏党篇', '第六季'],
    ['m7', '魏家逆子成首辅第七季：姑苏篇', '第七季'],
    ['m8', '魏家逆子成首辅第八季：谋攻篇', '第八季'],
    ['m9', '魏家逆子成首辅第九季：始计篇', '第九季'],
    ['m10', '魏家逆子成首辅第十季：兵势篇', '第十季'],
    ['m11', '魏家逆子成首辅第十一季：半朝篇', '第十一季'],
  ];
  const parsed = parseDramaSeasonsResponse({
    albumId: '7655951352136207384',
    albumSerialCount: 12,
    currentOrder: 4,
    seasons: rows.map(([seriesId, title, label], order) => ({
      seriesId,
      title,
      label,
      order,
      relatedAlbumId: '7655951352136207384',
      episodeCount: 60,
      contentType: 1004,
      videoPlatform: 3,
      dramaType: 'AI剧',
    })),
  });
  const albumItems = toAlbumSeasonItems(parsed, 'm4');
  assert.equal(albumItems.length, 11);
  assert.deepEqual(albumItems.map((entry) => entry.label), rows.map(([, , label]) => label));
  assert.deepEqual(albumItems.map((entry) => entry.order), rows.map((_, index) => index));
  assert.deepEqual(albumItems.map((entry) => entry.title), rows.map(([, title]) => title));
  const layout = layoutOf(albumItems);
  assert.equal(layout.series.length, 1);
  assert.equal(layout.series[0].title, '魏家逆子成首辅');
  assert.equal(layout.series[0].latestSeason, '第十一季');
  assert.equal(selectNextSeason(albumItems, layout, 'm4')?.seriesId, 'm5');
  assert.equal(selectNextSeason(albumItems, layout, 'm11'), undefined);
});
