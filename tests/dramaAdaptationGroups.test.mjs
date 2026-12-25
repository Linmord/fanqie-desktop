import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dramaAdaptationCategory,
  dramaSeasonLabelOf,
  mergeDramaAdaptationSources,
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

  // 原著改编与合集季按组键合并：有部分小组时也不能丢掉无专辑/另一专辑的 fallback 组。
  const adaptation = splitDramaAdaptationLayout([
    item('n1', '原著改编第一季', 0, 'album-novel'),
    item('n2', '原著改编第二季', 1, 'album-novel'),
  ]);
  const preferred = visibleSeriesGroups(adaptation.series, albumLayout.series, 's3');
  assert.equal(preferred.length, 2);
  assert.deepEqual(preferred[0].items.map((entry) => entry.seriesId), ['n1', 'n2']);
  assert.equal(preferred[1].base, '算死仙');
  assert.equal(preferred[1].items.length, 10);
  assert.equal(preferred[1].latestSeason, '第十一季');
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

test('真实标题形态：中间季号、3D版、前缀数字逆生、无季号分宗/折桂', () => {
  const mainRows = [
    ['s1', '魏家逆子成首辅分宗篇', 4],
    ['s2', '魏家逆子成首辅折桂篇', 8],
    ['s3', '魏家逆子成首辅第三季：翰林篇', 10],
    ['s4', '魏家逆子成首辅第四季：春袍篇', 12],
    ['s5', '魏家逆子成首辅第五季：党争篇', 13],
    ['s6', '魏家逆子成首辅第六季：魏党篇', 17],
    ['s7', '魏家逆子成首辅第七季：姑苏篇', 19],
    ['s8', '魏家逆子成首辅第八季：谋攻篇', 18],
    ['s9', '魏家逆子成首辅第九季：始计篇', 22],
    ['s10', '魏家逆子成首辅第十季：兵势篇', 29],
    ['s11', '魏家逆子成首辅第十一季：半朝篇', 30],
  ];
  const mainItems = mainRows.map(([id, title, order]) => item(id, title, order, 'alb-main'));
  const mainLayout = splitDramaAdaptationLayout(mainItems);
  const main = mainLayout.series.find((group) => group.key === 'album:alb-main');
  assert.ok(main);
  assert.equal(main.title, '魏家逆子成首辅');
  assert.equal(main.base, '魏家逆子成首辅');
  assert.deepEqual(main.items.map((entry) => entry.seriesId), mainRows.map(([id]) => id));
  assert.deepEqual(main.items.map((entry) => dramaSeasonLabelOf(entry)), [
    '第一季', '第二季', '第三季', '第四季', '第五季', '第六季',
    '第七季', '第八季', '第九季', '第十季', '第十一季',
  ]);
  assert.equal(main.latestSeason, '第十一季');

  const yinsheng = splitDramaAdaptationLayout([
    item('y1', '逆生1:魏家逆子成首辅紫衣居首', 0, 'album-y'),
    item('y2', '逆生2:魏家逆子成首辅，紫衣居首', 1, 'album-y'),
    item('y3', '逆生3魏家逆子成首辅紫衣居首', 2, 'album-y'),
    item('y4', '逆生4:魏家逆子成首辅紫衣居首', 3, 'album-y'),
    item('y5', '逆生5魏家逆子成首辅紫衣居首', 4, 'album-y'),
    item('y6', '逆生6魏家逆子成首辅紫衣居首', 5, 'album-y'),
  ]);
  assert.equal(yinsheng.series.length, 1);
  assert.equal(yinsheng.series[0].title, '逆生');
  assert.deepEqual(
    yinsheng.series[0].items.map((entry) => dramaSeasonLabelOf(entry)),
    ['第一季', '第二季', '第三季', '第四季', '第五季', '第六季'],
  );
  assert.equal(yinsheng.series[0].latestSeason, '第六季');

  const third = splitDramaAdaptationLayout([
    item('d1', '魏家逆子成首辅3D版第一季', 0, 'album-3d'),
    item('d2', '魏家逆子成首辅3D版第二季', 1, 'album-3d'),
  ]);
  assert.equal(third.series.length, 1);
  assert.equal(third.series[0].title, '魏家逆子成首辅3D版');
  assert.equal(third.series[0].latestSeason, '第二季');

  const y2 = splitDramaAdaptationLayout([
    item('z1', '逆生：魏家逆子成首辅', 0, 'album-z'),
    item('z2', '逆生：魏家逆子成首辅第二季', 1, 'album-z'),
  ]);
  assert.equal(y2.series.length, 1);
  assert.equal(y2.series[0].title, '逆生：魏家逆子成首辅');
  assert.deepEqual(
    y2.series[0].items.map((entry) => dramaSeasonLabelOf(entry)),
    ['第一季', '第二季'],
  );

  // 3D版 里的 3 不是前缀季号；无专辑时仍按标题独立成其他改编。
  const plain = splitDramaAdaptationLayout([item('x', '序列：吃神者3D版', 0)]);
  assert.equal(plain.series.length, 0);
  assert.deepEqual(plain.other.map((entry) => entry.seriesId), ['x']);
});

test('魏家逆子示例：合并专辑季与全量改编后 5 个系列组、9 部独立改编不重不漏', () => {
  const mainSeasons = [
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
  const mainAdaptations = mainSeasons.map(([id, title], index) => ({
    ...item(id, title, [4, 8, 10, 12, 13, 17, 19, 18, 22, 29, 30][index], 'alb-main'),
    cover: `adv-${id}`,
  }));
  const albumItems = mainSeasons.map(([id, title, label], index) => ({
    ...item(id, title, index, 'alb-main'),
    label,
    cover: `album-${id}`,
  }));
  const mergedMain = mergeDramaAdaptationSources(mainAdaptations, albumItems);
  const mergedMainLayout = splitDramaAdaptationLayout(mergedMain);
  const mainGroup = mergedMainLayout.series.find((group) => group.key === 'album:alb-main');
  assert.ok(mainGroup);
  assert.deepEqual(mainGroup.items.map((entry) => entry.seriesId), mainSeasons.map(([id]) => id));
  assert.deepEqual(mainGroup.items.map((entry) => entry.label), mainSeasons.map(([, , label]) => label));
  assert.deepEqual(mainGroup.items.map((entry) => entry.order), mainSeasons.map((_, index) => index));
  // 同 seriesId 用合集数据补 label/order，但保留改编数据的 cover。
  assert.equal(mainGroup.items[0].cover, 'adv-m1');
  assert.equal(mainGroup.items[3].cover, 'adv-m4');

  const others = [
    ...['1', '2', '3', '4', '5', '6'].map((n, index) => item(
      `y${n}`,
      `逆生${n}${n === '2' ? ':' : (n === '1' || n === '4' ? ':' : '')}魏家逆子成首辅${n === '2' ? '，' : ''}紫衣居首`,
      index,
      'alb-y',
    )),
    item('d1', '魏家逆子成首辅3D版第一季', 0, 'alb-3d'),
    item('d2', '魏家逆子成首辅3D版第二季', 1, 'alb-3d'),
    item('z1', '逆生：魏家逆子成首辅', 0, 'alb-z'),
    item('z2', '逆生：魏家逆子成首辅第二季', 1, 'alb-z'),
    item('g1', '魏家逆子成首辅，割袍后我权倾天下', 0, 'alb-single'),
    ...[
      '魏家孽种成首辅，全族跪求我认祖',
      '魏家逆子成首辅，全族恭请我认祖',
      '魏家逆子成首辅，全族悔求我归族',
      '换命逆生，魏家逆子成首辅',
      '魏家逆子成首辅',
      '魏家逆子成首辅，全族求我归宗认祖',
      '光耀门楣，魏家逆子成首辅',
      '魏家逆子成首辅：从偏院到内阁',
      '魏府双壁',
    ].map((title, index) => item(`o${index + 1}`, title, index)),
    { ...item('a1', '《逆子首辅》', 0), contentType: 1, videoPlatform: 0, dramaType: '真人讲书' },
    { ...item('a2', '民间故事：《魏家萌宝很可爱》', 1), contentType: 1, videoPlatform: 0, dramaType: '真人讲书' },
  ];
  const seriesLayout = splitDramaAdaptationLayout(
    mergeDramaAdaptationSources([...mainAdaptations, ...others], albumItems),
  );
  const albumLayout = splitDramaAdaptationLayout(albumItems);
  const groups = visibleSeriesGroups(seriesLayout.series, albumLayout.series, 'm4');
  assert.equal(groups.length, 5);

  const byKey = new Map(groups.map((group) => [group.key, group]));
  const mainVisible = byKey.get('album:alb-main');
  assert.ok(mainVisible);
  assert.equal(mainVisible.title, '魏家逆子成首辅');
  assert.equal(mainVisible.items.length, 10);
  assert.equal(mainVisible.latestSeason, '第十一季');
  assert.deepEqual(mainVisible.items.map((entry) => entry.seriesId), [
    'm1', 'm2', 'm3', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11',
  ]);
  assert.equal(mainVisible.items.some((entry) => entry.seriesId === 'm4'), false);

  const yGroup = byKey.get('album:alb-y');
  assert.ok(yGroup);
  assert.equal(yGroup.title, '逆生');
  assert.equal(yGroup.items.length, 6);
  assert.equal(yGroup.latestSeason, '第六季');
  const dGroup = byKey.get('album:alb-3d');
  assert.ok(dGroup);
  assert.equal(dGroup.title, '魏家逆子成首辅3D版');
  assert.equal(dGroup.items.length, 2);
  const zGroup = byKey.get('album:alb-z');
  assert.ok(zGroup);
  assert.equal(zGroup.title, '逆生：魏家逆子成首辅');
  assert.equal(zGroup.items.length, 2);
  const singleGroup = byKey.get('album:alb-single');
  assert.ok(singleGroup);
  assert.equal(singleGroup.items.length, 1);

  const seriesIds = new Set(groups.flatMap((group) => group.items.map((entry) => entry.seriesId)));
  const otherPlayable = seriesLayout.other.filter(
    (entry) => entry.seriesId !== 'm4' && entry.contentType !== 1 && entry.dramaType !== '真人讲书',
  );
  assert.equal(otherPlayable.length, 9);
  assert.deepEqual(otherPlayable.map((entry) => entry.seriesId), ['o1', 'o2', 'o3', 'o4', 'o5', 'o6', 'o7', 'o8', 'o9']);
  assert.equal(otherPlayable.some((entry) => seriesIds.has(entry.seriesId)), false);
});

test('visibleSeriesGroups 优先组只有 3D 小组时仍补全主专辑组，并用合集 label/order 保留改编 cover', () => {
  const fallbackMain = splitDramaAdaptationLayout([
    { ...item('a1', '魏家逆子成首辅分宗篇', 0, 'alb-main'), label: '第一季', cover: 'album-a1' },
    { ...item('a2', '魏家逆子成首辅折桂篇', 1, 'alb-main'), label: '第二季', cover: 'album-a2' },
    { ...item('a3', '魏家逆子成首辅第三季：翰林篇', 2, 'alb-main'), label: '第三季', cover: 'album-a3' },
  ]);
  const preferred = splitDramaAdaptationLayout([
    { ...item('d1', '魏家逆子成首辅3D版第一季', 0, 'alb-3d'), cover: 'adv-d1' },
    { ...item('d2', '魏家逆子成首辅3D版第二季', 1, 'alb-3d'), cover: 'adv-d2' },
    // 与 fallback 同 album，模拟 preferred 条目的 label/order 尚未补全、cover 来自改编数据。
    { ...item('a1', '魏家逆子成首辅分宗篇', 9, 'alb-main'), cover: 'adv-a1' },
  ]);
  const groups = visibleSeriesGroups(preferred.series, fallbackMain.series, 'none');
  assert.equal(groups.length, 2);
  const main = groups.find((group) => group.key === 'album:alb-main');
  assert.ok(main);
  assert.equal(main.items.length, 3);
  assert.deepEqual(main.items.map((entry) => entry.seriesId), ['a1', 'a2', 'a3']);
  assert.equal(main.items[0].cover, 'adv-a1');
  assert.equal(main.items[0].label, '第一季');
  assert.equal(main.items[0].order, 0);
  assert.equal(main.items[1].cover, 'album-a2');
  assert.equal(main.latestSeason, '第三季');
  assert.equal(groups.some((group) => group.key === 'album:alb-3d'), true);
});
