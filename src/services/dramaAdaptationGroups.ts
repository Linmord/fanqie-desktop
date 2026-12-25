import type { DramaAdaptation } from './dramaAdaptations';

const SEASON_RE = /(?:第[一二三四五六七八九十百零〇两\d]+[季部]|season\s*\d+|s\d+)\s*$/i;
const PUNCT_RE = /[：:·・•\-—_\s]/g;
const CN_NUMBERS = '零一二三四五六七八九十';

function stripSeason(title: string): string {
  const text = String(title || '');
  const match = text.match(SEASON_RE);
  return match ? text.slice(0, match.index) : text;
}

function normalizedBase(title: string): string {
  return stripSeason(title).replace(PUNCT_RE, '').trim();
}

function seasonNumber(label: string): number {
  const text = String(label || '');
  const arabic = text.match(/\d+/);
  if (arabic) return Number(arabic[0]);
  const chinese = text.match(/[一二三四五六七八九十]+/)?.[0];
  if (!chinese) return 0;
  if (chinese === '十') return 10;
  const ten = chinese.indexOf('十');
  if (ten >= 0) {
    // 「十一」省略了十位上的「一」，ten===0 时十位按 1 计（否则会被算成第 1 季）。
    const left = ten > 0 ? CN_NUMBERS.indexOf(chinese[ten - 1]) : 1;
    const right = ten < chinese.length - 1 ? CN_NUMBERS.indexOf(chinese[ten + 1]) : 0;
    return left * 10 + right;
  }
  return CN_NUMBERS.indexOf(chinese[0]);
}

/** 从标题里抽「第二季 / 第3部 / Season 2」做角标；没有就返回空。 */
export function dramaSeasonLabel(title: string): string {
  const match = String(title || '').match(SEASON_RE);
  return match ? match[0].replace(/\s+/g, '') : '';
}

export interface DramaAdaptationGroup {
  base: string;
  title: string;
  latestSeason: string;
  items: DramaAdaptation[];
}

export interface DramaAdaptationLayout {
  series: DramaAdaptationGroup[];
  other: DramaAdaptation[];
}

export type DramaAdaptationKind = 'comic' | 'live' | 'ai' | 'audio';

export const DRAMA_ADAPTATION_KINDS: Array<{ key: DramaAdaptationKind; label: string }> = [
  { key: 'comic', label: '漫剧' },
  { key: 'live', label: '真人剧' },
  { key: 'ai', label: 'AI剧' },
  { key: 'audio', label: '听书' },
];

/** 真人讲书在改编接口里是 contentType=1 + videoPlatform=0，不是普通短剧。 */
export function isAudiobookAdaptation(
  item: Pick<DramaAdaptation, 'dramaType' | 'videoPlatform' | 'contentType'>,
): boolean {
  return item.dramaType === '真人讲书' || (item.videoPlatform === 0 && item.contentType === 1);
}

/**
 * 其他改编的四类筛选：
 * - 听书：真人讲书/真人主播（abook）
 * - 真人剧：contentType=1 的真人短剧
 * - 漫剧：contentType=1004 且不是 AI 剧
 * - AI剧：AI短剧(1002)、AI剧(1004+ai_video)、AI漫剧(1007)
 */
export function dramaAdaptationCategory(
  item: Pick<DramaAdaptation, 'contentType' | 'videoPlatform' | 'videoCategory' | 'dramaType'>,
): DramaAdaptationKind | '' {
  if (isAudiobookAdaptation(item)) return 'audio';
  const contentType = Number(item.contentType) || 0;
  const category = String(item.videoCategory || '').trim().toLowerCase();
  const type = String(item.dramaType || '').trim();
  if (type.toUpperCase().includes('AI') || category === 'ai_video') return 'ai';
  if (contentType === 1) return 'live';
  if (contentType === 1002 || contentType === 1007) return 'ai';
  if (contentType === 1004) return 'comic';
  if (!type) return '';
  if (type.includes('漫')) return 'comic';
  if (type.includes('真人')) return 'live';
  return '';
}

function seasonRank(item: DramaAdaptation): number {
  const rank = seasonNumber(dramaSeasonLabel(item.title));
  // 无季号标题（如《大明：我真不是万寿帝君》）在系列组内视作第一季
  return rank > 0 ? rank : 1;
}

/** 同名独立改编（如另一条《第二季》专辑）用 related_album_id 隔离，避免混进主系列。 */
function adaptationGroupKey(item: DramaAdaptation, base: string): string {
  const album = String(item.relatedAlbumId || '').trim();
  return album ? `${base}\u0001${album}` : base;
}

/** 当前季在系列分组里的下一季；已是最后一季或不在系列里时返回 undefined。 */
export function nextDramaSeason(
  layout: DramaAdaptationLayout,
  seriesId: string,
): DramaAdaptation | undefined {
  if (!seriesId) return undefined;
  for (const group of layout.series) {
    const index = group.items.findIndex((item) => item.seriesId === seriesId);
    if (index < 0) continue;
    const currentRank = seasonRank(group.items[index]);
    for (let i = index + 1; i < group.items.length; i += 1) {
      const candidate = group.items[i];
      if (seasonRank(candidate) > currentRank) return candidate;
    }
    return undefined;
  }
  return undefined;
}

/**
 * 改编剧场布局：
 * - 有明确「第 N 季/部」且同一系列（同归一化剧名 + 同 related_album_id）至少 2 部的，
 *   收进「系列剧」横向季卡；组内缺显式第一季时，无季号的同名条目按第一季补入；
 * - 单季、3D 版、同名独立改编等，全部放进「其他改编」竖排列表。
 */
export function splitDramaAdaptationLayout(items: DramaAdaptation[]): DramaAdaptationLayout {
  const grouped = new Map<string, { base: string; title: string; items: DramaAdaptation[] }>();

  for (const item of items) {
    const base = normalizedBase(item.title);
    if (!base) continue;
    const key = adaptationGroupKey(item, base);
    const group = grouped.get(key);
    if (group) group.items.push(item);
    else {
      grouped.set(key, {
        base,
        title: stripSeason(item.title).trim() || item.title,
        items: [item],
      });
    }
  }

  const series: DramaAdaptationGroup[] = [];
  const consumed = new Set<DramaAdaptation>();

  for (const group of grouped.values()) {
    const explicit = group.items.filter((item) => !!dramaSeasonLabel(item.title));
    if (!explicit.length) continue;
    const hasFirstSeason = explicit.some(
      (item) => seasonNumber(dramaSeasonLabel(item.title)) === 1,
    );
    const seasonless = group.items.filter((item) => !dramaSeasonLabel(item.title));
    const extras = hasFirstSeason ? [] : seasonless;
    const seasonItems = [...explicit, ...extras].sort((a, b) => {
      const rank = seasonRank(a) - seasonRank(b);
      return rank || a.order - b.order;
    });
    if (seasonItems.length < 2) continue;
    const latest = seasonItems[seasonItems.length - 1];
    series.push({
      base: group.base,
      title: group.title,
      latestSeason: dramaSeasonLabel(latest.title),
      items: seasonItems,
    });
    for (const item of seasonItems) consumed.add(item);
  }

  const other = items.filter((item) => !consumed.has(item));
  series.sort((a, b) => a.items[0].order - b.items[0].order);
  other.sort((a, b) => a.order - b.order);
  return { series, other };
}

/**
 * 探索栏 / 切换剧面板展示用的系列组：过滤掉当前季与听书条目，过滤后为空的组不展示。
 * 原著改编列表没有可展示分组时，回退到合集季列表分组（无原著短剧）。
 */
export function visibleSeriesGroups(
  preferred: DramaAdaptationGroup[],
  fallback: DramaAdaptationGroup[],
  currentSeriesId: string,
): DramaAdaptationGroup[] {
  const clean = (groups: DramaAdaptationGroup[]) => groups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => item.seriesId !== currentSeriesId && !isAudiobookAdaptation(item)),
    }))
    .filter((group) => group.items.length > 0);
  const primary = clean(preferred);
  return primary.length > 0 ? primary : clean(fallback);
}
