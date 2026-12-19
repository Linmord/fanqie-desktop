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
    const left = ten > 0 ? CN_NUMBERS.indexOf(chinese[ten - 1]) : 0;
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

/** 当前季在系列分组里的下一季；已是最后一季或不在系列里时返回 undefined。 */
export function nextDramaSeason(
  layout: DramaAdaptationLayout,
  seriesId: string,
): DramaAdaptation | undefined {
  if (!seriesId) return undefined;
  for (const group of layout.series) {
    const index = group.items.findIndex((item) => item.seriesId === seriesId);
    if (index >= 0) return group.items[index + 1];
  }
  return undefined;
}

/**
 * 改编剧场布局：
 * - 有明确「第 N 季/部」且同一系列至少 2 部的，收进「系列剧」横向季卡；
 * - 单季、3D 版、同名独立改编等，全部放进「其他改编」竖排列表。
 */
export function splitDramaAdaptationLayout(items: DramaAdaptation[]): DramaAdaptationLayout {
  const grouped = new Map<string, { title: string; items: DramaAdaptation[] }>();
  const other: DramaAdaptation[] = [];

  for (const item of items) {
    if (!dramaSeasonLabel(item.title)) {
      other.push(item);
      continue;
    }
    const key = normalizedBase(item.title);
    if (!key) {
      other.push(item);
      continue;
    }
    const group = grouped.get(key);
    if (group) group.items.push(item);
    else grouped.set(key, { title: stripSeason(item.title).trim() || item.title, items: [item] });
  }

  const series: DramaAdaptationGroup[] = [];
  for (const [base, group] of grouped) {
    if (group.items.length < 2) {
      other.push(...group.items);
      continue;
    }
    const seasonItems = [...group.items].sort((a, b) => {
      const rank = seasonNumber(dramaSeasonLabel(a.title)) - seasonNumber(dramaSeasonLabel(b.title));
      return rank || a.order - b.order;
    });
    const latest = seasonItems[seasonItems.length - 1];
    series.push({
      base,
      title: group.title,
      latestSeason: dramaSeasonLabel(latest.title),
      items: seasonItems,
    });
  }

  series.sort((a, b) => a.items[0].order - b.items[0].order);
  other.sort((a, b) => a.order - b.order);
  return { series, other };
}
