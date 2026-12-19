import type { CommentSticker, CommentTitleBadge } from '../../types';

export interface NovelCommentIdentity {
  isAuthor?: boolean;
  isBookAuthor?: boolean;
  isPlatformWriter?: boolean;
  bookId?: string;
  creatorId?: string;
  userId?: string;
  userName?: string;
  isVip?: boolean;
  vipLevel?: 'vip' | 'svip';
  titles?: string[];
  titleBadges?: CommentTitleBadge[];
  sticker?: CommentSticker | null;
  fanRankNum?: number;
  fanRankTitle?: string;
  isOwner?: boolean;
}

export interface NovelCommentContext {
  bookId?: string;
  bookAuthor?: string;
}

export interface NovelCommentBadges {
  author: boolean;
  vip: 'vip' | 'svip' | null;
  title: string | null;
  /** 活动称号（已去掉作者/VIP 这类身份称号，可多个） */
  titles: CommentTitleBadge[];
  sticker: CommentSticker | null;
  /** 粉丝榜称号（fanRankNum 在 1-100 才返回） */
  fanTitle: string | null;
  /** 楼主 */
  owner: boolean;
}

const normalizeTitle = (value: string) =>
  value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

const normalizeName = (value: string | undefined) =>
  String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

const AUTHOR_TITLE = /^(?:作者|作家)(?:lv\.?[0-9a-z]+)?$/i;
const VIP_TITLE = /^(svip|vip)(?:会员)?(?:lv\.?[0-9a-z]+)?$/i;

type RGB = [number, number, number];

/** 解析 #rgb / #rrggbb / rgb() / rgba()，解析不了就返回 null（例如渐变、CSS 变量）。 */
function parseColor(value: string | undefined): RGB | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1].length === 3
      ? hex[1].split('').map((c) => c + c).join('')
      : hex[1];
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const rgb = raw.match(/^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)/i);
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function relativeLuminance([r, g, b]: RGB): number {
  const channel = (value: number) => {
    const v = Math.min(255, Math.max(0, value)) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: RGB, b: RGB): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * 活动称号的文字色。
 *
 * 上游 title_default_color 偶尔会给深蓝字配橙色底（「灵感探索者」），对比度不到
 * 2:1，字直接糊在底色里。有底色时先算一次对比度，低于 4.5:1 就按底色明暗在
 * 黑/白之间重选；没有底色时才沿用上游颜色。
 */
export function badgeTextColor(badge: CommentTitleBadge): string | undefined {
  const bg = parseColor(badge.bgColor);
  if (!bg) return badge.color;
  const fg = parseColor(badge.color);
  if (fg && contrastRatio(bg, fg) >= 4.5) return badge.color;
  return relativeLuminance(bg) > 0.45 ? '#1f1f1f' : '#ffffff';
}

export function isIdentityOrLevelTitle(value: string): boolean {
  const normalized = normalizeTitle(value);
  return AUTHOR_TITLE.test(normalized) || VIP_TITLE.test(normalized);
}

export function novelCommentBadges(
  comment: NovelCommentIdentity,
  context: NovelCommentContext = {},
): NovelCommentBadges {
  let rawVip: 'vip' | 'svip' | null = null;
  const badges: CommentTitleBadge[] = [];
  const fallbackTitles: string[] = [];
  const seen = new Set<string>();
  const pushBadge = (badge: CommentTitleBadge) => {
    const key = normalizeTitle(badge.text || '');
    if (!key || seen.has(key)) return;
    seen.add(key);
    badges.push(badge);
  };
  for (const raw of comment.titles || []) {
    const text = String(raw ?? '').trim();
    if (!text) continue;
    const normalized = normalizeTitle(text);
    if (AUTHOR_TITLE.test(normalized)) continue;
    const vipMatch = normalized.match(VIP_TITLE);
    if (vipMatch) {
      if (vipMatch[1] === 'svip') rawVip = 'svip';
      else if (rawVip !== 'svip') rawVip = 'vip';
      continue;
    }
    fallbackTitles.push(text);
  }
  for (const raw of comment.titleBadges || []) {
    const text = String(raw?.text ?? '').trim();
    if (!text) continue;
    const normalized = normalizeTitle(text);
    if (raw.isVip || raw.vipLevel) {
      const level = raw.vipLevel === 'svip' || normalized.includes('svip') ? 'svip' : 'vip';
      if (level === 'svip' || rawVip !== 'svip') rawVip = level;
      continue;
    }
    if (raw.isAuthor || AUTHOR_TITLE.test(normalized)) continue;
    pushBadge({ ...raw, text });
  }
  if (!comment.titleBadges?.length) {
    for (const text of fallbackTitles) pushBadge({ text });
  }

  const structuredVip = comment.vipLevel === 'svip'
    ? 'svip'
    : comment.vipLevel === 'vip' || comment.isVip
      ? 'vip'
      : null;
  const vip = rawVip === 'svip' || structuredVip === 'svip'
    ? 'svip'
    : rawVip === 'vip' || structuredVip === 'vip'
      ? 'vip'
      : null;
  const writerTitle = (comment.titles || []).some((raw) => AUTHOR_TITLE.test(normalizeTitle(String(raw ?? ''))));
  const platformWriter = comment.isPlatformWriter === true
    || (comment.isPlatformWriter === undefined && writerTitle);
  const bookMatches = !context.bookId || !comment.bookId || comment.bookId === context.bookId;
  const creatorMatch = !!comment.creatorId && comment.creatorId !== '0'
    && !!comment.userId && comment.creatorId === comment.userId;
  let author = false;
  if (comment.isBookAuthor === true) author = true;
  else if (comment.isBookAuthor === false) author = false;
  else if (creatorMatch && bookMatches) author = true;
  else if (
    comment.isAuthor === true
    && !platformWriter
    && bookMatches
    && !!context.bookAuthor
    && normalizeName(comment.userName) === normalizeName(context.bookAuthor)
  ) {
    author = true;
  }
  let fanTitle = comment.fanRankTitle
    && (comment.fanRankNum ?? 0) >= 1
    && (comment.fanRankNum ?? 0) <= 100
    ? comment.fanRankTitle
    : null;
  if (fanTitle && badges.some((badge) => normalizeTitle(badge.text || '') === normalizeTitle(fanTitle || ''))) {
    fanTitle = null;
  }
  if (fanTitle && comment.sticker?.name
    && normalizeTitle(fanTitle) === normalizeTitle(comment.sticker.name)) {
    fanTitle = null;
  }
  const stickerName = normalizeTitle(comment.sticker?.name || '');
  const visibleBadges = stickerName
    ? badges.filter((badge) => normalizeTitle(badge.text || '') !== stickerName)
    : badges;
  return {
    author,
    vip,
    title: visibleBadges[0]?.text ?? null,
    titles: visibleBadges,
    sticker: comment.sticker ?? null,
    fanTitle,
    owner: comment.isOwner === true,
  };
}
