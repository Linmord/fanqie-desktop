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
}

export interface NovelCommentContext {
  bookId?: string;
  bookAuthor?: string;
}

export interface NovelCommentBadges {
  author: boolean;
  vip: 'vip' | 'svip' | null;
  title: string | null;
}

const normalizeTitle = (value: string) =>
  value.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

const normalizeName = (value: string | undefined) =>
  String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

const AUTHOR_TITLE = /^(?:作者|作家)(?:lv\.?[0-9a-z]+)?$/i;
const VIP_TITLE = /^(svip|vip)(?:会员)?(?:lv\.?[0-9a-z]+)?$/i;

export function isIdentityOrLevelTitle(value: string): boolean {
  const normalized = normalizeTitle(value);
  return AUTHOR_TITLE.test(normalized) || VIP_TITLE.test(normalized);
}

export function novelCommentBadges(
  comment: NovelCommentIdentity,
  context: NovelCommentContext = {},
): NovelCommentBadges {
  let rawVip: 'vip' | 'svip' | null = null;
  let title: string | null = null;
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
    if (title === null) title = text;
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
  return {
    author,
    vip,
    title,
  };
}
