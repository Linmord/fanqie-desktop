import type { DramaAdaptation } from './dramaAdaptations';

const SEASON_MARKER = '第[一二三四五六七八九十百零〇两\\d]+[季部]|season\\s*\\d+|s\\d+';
const SEASON_ANY_RE = new RegExp(SEASON_MARKER, 'i');
// 逆生1:... / 逆生3魏... / 某剧2 这类前缀季号；3D版 的 3 后面跟字母，不算季号。
const PREFIX_SEASON_RE = /^([^\d]+?)(\d{1,3})(?!\d)(?=$|[:：、，,。.·・\-_\s]|[\u3400-\u9fff])/;
const PUNCT_RE = /[：:·・•\-—_\s]/g;
const TRAILING_PUNCT_RE = /[：:·・•\-—_\s]+$/;
const PLACEHOLDER_TITLE_RE = /^(?:当前短剧|改编短剧\s*\d+|改编\s*\d+|短剧)$/;
const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_NUMS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

function chineseSeasonNumber(raw: string): number {
  let total = 0;
  let digit = 0;
  let seen = false;
  for (const ch of raw) {
    if (ch === '百') {
      total += (digit || 1) * 100;
      digit = 0;
      seen = true;
    } else if (ch === '十') {
      total += (digit || 1) * 10;
      digit = 0;
      seen = true;
    } else if (ch in CN_DIGITS) {
      digit = CN_DIGITS[ch];
      seen = true;
    }
  }
  return seen ? total + digit : 0;
}

function chineseNumberText(num: number): string {
  if (num < 10) return CN_NUMS[num];
  if (num < 20) return `十${num % 10 ? CN_NUMS[num % 10] : ''}`;
  if (num < 100) {
    const tens = Math.floor(num / 10);
    const ones = num % 10;
    return `${CN_NUMS[tens]}十${ones ? CN_NUMS[ones] : ''}`;
  }
  if (num < 1000) {
    const hundreds = Math.floor(num / 100);
    const rest = num % 100;
    let out = `${CN_NUMS[hundreds]}百`;
    if (!rest) return out;
    if (rest < 10) return `${out}零${CN_NUMS[rest]}`;
    if (rest < 20) return `${out}一十${rest % 10 ? CN_NUMS[rest % 10] : ''}`;
    out += `${CN_NUMS[Math.floor(rest / 10)]}十`;
    if (rest % 10) out += CN_NUMS[rest % 10];
    return out;
  }
  return String(num);
}

function generatedSeasonLabel(rank: number): string {
  return `第${chineseNumberText(rank)}季`;
}

interface ParsedDramaTitle {
  label: string;
  rank: number;
  base: string;
  cleanTitle: string;
}

function parseDramaTitle(title: string): ParsedDramaTitle {
  const text = String(title || '').trim();
  const any = text.match(SEASON_ANY_RE);
  if (any && any.index !== undefined) {
    const label = any[0].replace(/\s+/g, '');
    const prefix = text.slice(0, any.index).trim();
    return {
      label,
      rank: seasonNumber(label),
      base: prefix.replace(PUNCT_RE, '').trim(),
      cleanTitle: prefix || text,
    };
  }
  const pref = text.match(PREFIX_SEASON_RE);
  if (pref) {
    const prefix = pref[1].trim();
    const rank = Number(pref[2]);
    const base = prefix.replace(PUNCT_RE, '').trim();
    if (base && rank > 0) {
      return {
        label: generatedSeasonLabel(rank),
        rank,
        base,
        cleanTitle: prefix || text,
      };
    }
  }
  return {
    label: '',
    rank: 0,
    base: text.replace(PUNCT_RE, '').trim(),
    cleanTitle: text,
  };
}

function stripSeason(title: string): string {
  return parseDramaTitle(title).cleanTitle;
}

function seasonNumber(label: string): number {
  const text = String(label || '');
  const arabic = text.match(/\d+/);
  if (arabic) return Number(arabic[0]);
  const chinese = text.match(/[一二两三四五六七八九十百零〇]+/)?.[0];
  if (!chinese) return 0;
  return chineseSeasonNumber(chinese);
}

/** 从标题里抽「第二季 / 第3部 / Season 2 / 逆生1」做角标；没有就返回空。 */
export function dramaSeasonLabel(title: string): string {
  return parseDramaTitle(title).label;
}

/**
 * 合集季条目有时季号只在 label 里（如 title=算死仙、label=第一季 / 1）。
 * 两个字段都用同一套解析校验，避免把「热播/HD」等运营角标误当季号。
 */
export function dramaSeasonLabelOf(item: { title?: string; label?: string }): string {
  const fromTitle = dramaSeasonLabel(String(item.title || ''));
  if (fromTitle) return fromTitle;
  const fromLabel = dramaSeasonLabel(String(item.label || ''));
  if (fromLabel) return fromLabel;
  const raw = String(item.label || '').trim();
  return /^\d+$/.test(raw) && Number(raw) > 0 ? `第${raw}季` : '';
}

export type DramaAdaptationWithSeason = DramaAdaptation & {
  label?: string;
  seasonOrder?: number;
};

export interface DramaAdaptationGroup {
  /** 分组键：优先 related_album_id，无专辑时退回归一化标题；同 base 不同专辑靠它隔离 */
  key?: string;
  base: string;
  title: string;
  latestSeason: string;
  items: DramaAdaptationWithSeason[];
}

export interface DramaAdaptationLayout {
  series: DramaAdaptationGroup[];
  other: DramaAdaptationWithSeason[];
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
  const rank = seasonNumber(dramaSeasonLabelOf(item));
  // 无季号标题（如《大明：我真不是万寿帝君》）在系列组内视作第一季
  return rank > 0 ? rank : 1;
}

function labelFromField(item: DramaAdaptationWithSeason): { label: string; rank: number } {
  const raw = String(item.label || '').trim();
  if (!raw) return { label: '', rank: 0 };
  const fromLabel = dramaSeasonLabel(raw);
  if (fromLabel) return { label: fromLabel, rank: seasonNumber(fromLabel) };
  if (/^\d+$/.test(raw) && Number(raw) > 0) {
    return { label: `第${raw}季`, rank: Number(raw) };
  }
  return { label: '', rank: 0 };
}

function resolveItemSeason(
  item: DramaAdaptationWithSeason,
  parsed: ParsedDramaTitle,
): { label: string; rank: number } {
  if (parsed.label) return { label: parsed.label, rank: parsed.rank || seasonNumber(parsed.label) };
  return labelFromField(item);
}

interface WorkingEntry {
  item: DramaAdaptationWithSeason;
  index: number;
  parsed: ParsedDramaTitle;
  resolved: { label: string; rank: number };
  unlabeled: boolean;
  finalLabel: string;
  finalRank: number;
}

interface WorkingGroup {
  key: string;
  albumId: string;
  entries: WorkingEntry[];
}

function commonPrefix(values: string[]): string {
  if (!values.length) return '';
  let prefix = values[0];
  for (let i = 1; i < values.length; i += 1) {
    const value = values[i];
    let at = 0;
    const max = Math.min(prefix.length, value.length);
    while (at < max && prefix[at] === value[at]) at += 1;
    prefix = prefix.slice(0, at);
    if (!prefix) break;
  }
  return prefix;
}

function compareSeriesItems(a: DramaAdaptationWithSeason, b: DramaAdaptationWithSeason): number {
  const rank = seasonRank(a) - seasonRank(b);
  if (rank) return rank;
  const order = (Number(a.order) || 0) - (Number(b.order) || 0);
  if (order) return order;
  return String(a.seriesId || '').localeCompare(String(b.seriesId || ''));
}

/**
 * 合并两个数据源的改编剧条目：
 * - 改编数据保留 cover/episodeCount/分类/isMain 等字段；
 * - 合集季数据（albumAuthoritative）补全/覆盖 label 与 order，并补上缺失的季；
 * - 占位标题（当前短剧/改编 N）在拿到真实标题时替换。
 */
export function mergeDramaAdaptationSources(
  adaptations: DramaAdaptation[],
  albumItems: DramaAdaptationWithSeason[] = [],
): DramaAdaptationWithSeason[] {
  const result: DramaAdaptationWithSeason[] = [];
  const indexById = new Map<string, number>();
  const add = (item: DramaAdaptationWithSeason, albumAuthoritative: boolean) => {
    const id = String(item.seriesId || '').trim();
    if (!id) return;
    const existingIndex = indexById.get(id);
    if (existingIndex === undefined) {
      indexById.set(id, result.length);
      result.push({ ...item });
      return;
    }
    result[existingIndex] = mergeAdaptationItems(result[existingIndex], item, albumAuthoritative);
  };
  for (const item of adaptations) add(item, false);
  for (const item of albumItems) add(item, true);
  return result;
}

function mergeAdaptationItems(
  primary: DramaAdaptationWithSeason,
  supplement: DramaAdaptationWithSeason,
  albumAuthoritative: boolean,
): DramaAdaptationWithSeason {
  const primaryTitle = String(primary.title || '').trim();
  const supplementTitle = String(supplement.title || '').trim();
  const title = (!primaryTitle || PLACEHOLDER_TITLE_RE.test(primaryTitle)) && supplementTitle
    ? supplementTitle
    : (primaryTitle || supplementTitle);
  const supplementOrder = typeof supplement.order === 'number' && Number.isFinite(supplement.order)
    ? supplement.order
    : undefined;
  const order = albumAuthoritative && supplementOrder !== undefined
    ? supplementOrder
    : primary.order;
  const label = albumAuthoritative
    ? (String(supplement.label || '').trim() || primary.label)
    : (primary.label || supplement.label);
  return {
    ...primary,
    title,
    cover: primary.cover || supplement.cover || '',
    episodeCount: primary.episodeCount || supplement.episodeCount || 0,
    contentType: primary.contentType || supplement.contentType || 0,
    videoPlatform: primary.videoPlatform || supplement.videoPlatform || 0,
    videoCategory: primary.videoCategory || supplement.videoCategory || '',
    dramaType: primary.dramaType || supplement.dramaType || '',
    relatedAlbumId: supplement.relatedAlbumId || primary.relatedAlbumId || '',
    playable: primary.playable !== undefined ? primary.playable : (supplement.playable ?? true),
    isMain: Boolean(primary.isMain || supplement.isMain),
    order,
    label,
    seasonOrder: supplement.seasonOrder ?? primary.seasonOrder,
  };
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
 * - 主分组键优先用 related_album_id（同一专辑即同一系列组），无专辑才用归一化标题；
 * - 同组 ≥2 部的进入「系列剧」横向季卡：有显式季号按季号排序，无季号条目按专辑/组内顺序补齐
 *   「第一季…」label；无专辑的标题组仍要求有显式季号才成组；
 * - 单季、同名独立改编等进入「其他改编」竖排列表。
 */
export function splitDramaAdaptationLayout(items: DramaAdaptation[]): DramaAdaptationLayout {
  const grouped = new Map<string, WorkingGroup>();

  items.forEach((rawItem, index) => {
    if (!rawItem) return;
    const item = rawItem as DramaAdaptationWithSeason;
    const parsed = parseDramaTitle(String(item.title || ''));
    const resolved = resolveItemSeason(item, parsed);
    const albumId = String(item.relatedAlbumId || '').trim();
    const key = albumId ? `album:${albumId}` : (parsed.base ? `base:${parsed.base}` : '');
    if (!key) return;
    let group = grouped.get(key);
    if (!group) {
      group = { key, albumId, entries: [] };
      grouped.set(key, group);
    }
    group.entries.push({
      item,
      index,
      parsed,
      resolved,
      unlabeled: !resolved.label,
      finalLabel: resolved.label,
      finalRank: resolved.rank,
    });
  });

  const series: DramaAdaptationGroup[] = [];
  const consumed = new Set<DramaAdaptation>();

  for (const group of grouped.values()) {
    const isAlbumGroup = Boolean(group.albumId);
    const explicit = group.entries.filter((entry) => !entry.unlabeled);
    const unlabeled = group.entries.filter((entry) => entry.unlabeled);
    let seasonEntries: WorkingEntry[];

    if (isAlbumGroup) {
      // 同一专辑默认就是同一系列；单季合集只有首季/无季号（按第一季）单独成组，
      // 错配的第二季等（如同名独立版）仍归其他改编。
      if (!group.entries.length) continue;
      if (group.entries.length === 1) {
        const only = group.entries[0];
        if (!only.unlabeled && only.resolved.rank !== 1) continue;
      }
      seasonEntries = [...group.entries];
    } else {
      if (!explicit.length) continue;
      const hasFirstSeason = explicit.some((entry) => entry.finalRank === 1);
      seasonEntries = hasFirstSeason ? [...explicit] : [...explicit, ...unlabeled];
      if (seasonEntries.length < 2) continue;
    }

    if (unlabeled.length) {
      const usedRanks = new Set<number>();
      for (const entry of seasonEntries) {
        if (!entry.unlabeled && entry.finalRank > 0) usedRanks.add(entry.finalRank);
      }
      const targets = seasonEntries
        .filter((entry) => entry.unlabeled)
        .sort((a, b) => (a.item.order - b.item.order) || (a.index - b.index));
      let nextRank = 1;
      for (const entry of targets) {
        while (usedRanks.has(nextRank)) nextRank += 1;
        entry.finalRank = nextRank;
        entry.finalLabel = generatedSeasonLabel(nextRank);
        usedRanks.add(nextRank);
        nextRank += 1;
      }
    }

    seasonEntries.sort((a, b) =>
      (a.finalRank - b.finalRank)
      || (a.item.order - b.item.order)
      || (a.index - b.index));

    const cleanTitles = seasonEntries
      .map((entry) => entry.parsed.cleanTitle.trim())
      .filter(Boolean);
    let title = commonPrefix(cleanTitles).replace(TRAILING_PUNCT_RE, '').trim();
    if (!title) title = cleanTitles[0] || stripSeason(seasonEntries[0].item.title).trim();
    if (!title) title = seasonEntries[0].parsed.base || String(seasonEntries[0].item.seriesId || '').trim();
    const base = title.replace(PUNCT_RE, '').trim() || seasonEntries[0].parsed.base || title;
    const outputItems: DramaAdaptationWithSeason[] = seasonEntries.map((entry) => {
      const existingLabel = String(entry.item.label || '').trim();
      if (!existingLabel && entry.finalLabel) {
        return { ...entry.item, label: entry.finalLabel };
      }
      return entry.item;
    });
    const latest = seasonEntries[seasonEntries.length - 1];
    const latestSeason = latest.finalLabel || dramaSeasonLabelOf(latest.item);
    series.push({
      key: group.key,
      base,
      title,
      latestSeason,
      items: outputItems,
    });
    for (const entry of seasonEntries) consumed.add(entry.item);
  }

  const other = items
    .filter((item) => !consumed.has(item))
    .map((item) => item as DramaAdaptationWithSeason)
    .sort((a, b) => a.order - b.order);
  series.sort((a, b) => a.items[0].order - b.items[0].order);
  return { series, other };
}

function groupKeyOf(group: DramaAdaptationGroup): string {
  if (group.key) return group.key;
  const album = (group.items || [])
    .map((item) => String(item.relatedAlbumId || '').trim())
    .find(Boolean) || '';
  if (album) return `album:${album}`;
  return `base:${String(group.base || '').trim()}`;
}

function latestSeasonOf(items: DramaAdaptationWithSeason[]): string {
  if (!items.length) return '';
  return dramaSeasonLabelOf(items[items.length - 1]);
}

/**
 * 探索栏右侧「系列剧」与「切换剧」面板共用的统一系列组口径：
 * - 合并原著改编组与合集季组：同一组键（优先专辑）合并条目，同一 seriesId 以合集季数据补全
 *   label/order，同时保留改编数据的 cover 等字段；
 * - 不再因为 preferred 有部分小组（如 3D 版）就整体丢弃 fallback 的主专辑组；
 * - 过滤掉当前季与听书条目、过滤后为空的组不展示。
 */
export function visibleSeriesGroups(
  preferred: DramaAdaptationGroup[],
  fallback: DramaAdaptationGroup[],
  currentSeriesId: string,
): DramaAdaptationGroup[] {
  const currentId = String(currentSeriesId || '').trim();
  const merged = new Map<string, DramaAdaptationGroup>();
  const groupOrder: string[] = [];

  const addGroup = (group: DramaAdaptationGroup, albumAuthoritative: boolean) => {
    if (!group) return;
    const key = groupKeyOf(group);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        ...group,
        key,
        items: [...(group.items || [])],
      });
      groupOrder.push(key);
      return;
    }
    const indexById = new Map<string, number>();
    existing.items.forEach((item, index) => {
      const id = String(item.seriesId || '').trim();
      if (id) indexById.set(id, index);
    });
    for (const incoming of group.items || []) {
      const id = String(incoming.seriesId || '').trim();
      if (!id) continue;
      const index = indexById.get(id);
      if (index === undefined) {
        indexById.set(id, existing.items.length);
        existing.items.push(incoming);
      } else {
        existing.items[index] = mergeAdaptationItems(
          existing.items[index],
          incoming,
          albumAuthoritative,
        );
      }
    }
    if ((!existing.title || existing.title === existing.base) && group.title) {
      existing.title = group.title;
    }
    if (!existing.base && group.base) existing.base = group.base;
  };

  for (const group of preferred || []) addGroup(group, false);
  for (const group of fallback || []) addGroup(group, true);

  // 同一 seriesId 若因缺 album 字段落到不同组，优先归到带专辑键的组，避免重复展示。
  const winnerBySeries = new Map<string, string>();
  for (const [key, group] of merged) {
    const isAlbumKey = key.startsWith('album:');
    for (const item of group.items) {
      const id = String(item.seriesId || '').trim();
      if (!id) continue;
      const previous = winnerBySeries.get(id);
      if (!previous) winnerBySeries.set(id, key);
      else if (isAlbumKey && !previous.startsWith('album:')) winnerBySeries.set(id, key);
    }
  }

  const out: DramaAdaptationGroup[] = [];
  for (const key of groupOrder) {
    const group = merged.get(key);
    if (!group) continue;
    const owned = group.items.filter((item) => {
      const id = String(item.seriesId || '').trim();
      return !id || winnerBySeries.get(id) === key;
    });
    const sorted = [...owned].sort(compareSeriesItems);
    const latestSeason = latestSeasonOf(sorted) || group.latestSeason || '';
    const items = sorted.filter(
      (item) => item.seriesId !== currentId && !isAudiobookAdaptation(item),
    );
    if (!items.length) continue;
    out.push({
      ...group,
      key,
      items,
      latestSeason,
    });
  }
  return out;
}
