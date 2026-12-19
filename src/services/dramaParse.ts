import type { CommentSticker, CommentTitleBadge, DramaTimePointEntry, DramaTimePointMap, ParaComment } from '@/types';

/**
 * 短剧接口返回的是 App 原始 JSON（data 节点原样透传），字段层级和段评完全不同，
 * 这里统一拍平成前端在用的 ParaComment / DramaTimePointMap。
 *
 * 原始结构（实测 2026-01，APP 7.3.9.32）：
 *   列表项：{ comment: { comment_id, common: { content.text, create_timestamp,
 *            service_id, user_info: { base_info.*, user_tag.* } },
 *            stat: { digg_count, reply_count }, user_action: { user_digg },
 *            expand: { score, score_suffix_text } } }
 *   回复项：{ reply_id, Common: {...}, stat, user_action }
 * 大小写两种写法都出现过（comment / Common），取值时一并兜住。
 */

type Rec = Record<string, unknown>;

function asRecord(value: unknown): Rec | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : null;
}

/** 按 key 取字段，同时接受首字母大写 / 小写两种写法 */
function pick(node: unknown, ...keys: string[]): unknown {
  const rec = asRecord(node);
  if (!rec) return undefined;
  for (const key of keys) {
    for (const name of [key, key.charAt(0).toUpperCase() + key.slice(1), key.charAt(0).toLowerCase() + key.slice(1)]) {
      const value = rec[name];
      if (value !== undefined && value !== null && value !== '') return value;
    }
  }
  return undefined;
}

/** 按路径逐层取值 */
function deep(node: unknown, ...path: string[]): unknown {
  let cur: unknown = node;
  for (const key of path) {
    cur = pick(cur, key);
    if (cur === undefined || cur === null) return undefined;
  }
  return cur;
}

function numOf(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value.trim().replace(/,/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function strOf(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function boolOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    return text === '1' || text === 'true' || text === 'yes';
  }
  return false;
}

function optionalBoolOf(value: unknown): boolean | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  return boolOf(value);
}

/** 头像/封面有时是 //host/path 或 http://，统一补成 https */
function httpsOf(value: unknown): string {
  const url = strOf(value);
  if (!url) return '';
  if (url.startsWith('//')) return 'https:' + url;
  if (url.startsWith('http://')) return 'https://' + url.slice(7);
  return url;
}

function arrOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** 短剧评论 service_id 与 data_type 同源：2=剧评正文、3=纯评分、4=集评；其余按小说段评回退。 */
function dramaServiceID(dataType: number) {
  return dataType === 2 || dataType === 3 || dataType === 4 ? dataType : 1;
}

/**
 * App 接口有几个方法直接回传 JSON 文本（RawComments / VideoTimePoint / EmoticonList），
 * 不先解成对象的话，下面所有按字段取值都会落空，界面只剩空列表。
 */
function parseJSONValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

type VipLevel = 'vip' | 'svip';

function vipLevelOfValue(value: unknown): VipLevel | undefined {
  const text = strOf(value).toLowerCase();
  if (text === 'svip') return 'svip';
  if (text === 'vip') return 'vip';
  return undefined;
}

function titleVipLevel(raw: unknown): VipLevel | undefined {
  const title = asRecord(raw);
  if (!title) return undefined;
  const intro = asRecord(parseJSONValue(pick(title, 'intro'))) ?? asRecord(pick(title, 'intro'));
  const values = [
    pick(title, 'zh_title'),
    pick(title, 'en_title'),
    pick(intro, 'title_id'),
    pick(intro, 'title_name'),
  ];
  let vip = false;
  for (const value of values) {
    const level = vipLevelOfValue(value);
    if (level === 'svip') return 'svip';
    if (level === 'vip') vip = true;
  }
  if (vip || boolOf(pick(title, 'is_vip_title'))) return 'vip';
  return undefined;
}

function dramaVipLevelOf(tag: unknown): VipLevel | undefined {
  let vip = false;
  for (const raw of arrOf(pick(tag, 'user_title_info'))) {
    const level = titleVipLevel(raw);
    if (level === 'svip') return 'svip';
    if (level === 'vip') vip = true;
  }
  if (vip) return 'vip';
  return boolOf(pick(tag, 'is_vip')) ? 'svip' : undefined;
}

function dramaWriterOf(tag: unknown): boolean {
  if (boolOf(pick(tag, 'is_author'))) return true;
  for (const raw of arrOf(pick(tag, 'user_title_info'))) {
    const title = asRecord(raw);
    if (!title) continue;
    if (boolOf(pick(title, 'is_author_title'))) return true;
    const intro = asRecord(parseJSONValue(pick(title, 'intro'))) ?? asRecord(pick(title, 'intro'));
    const zh = strOf(pick(title, 'zh_title')).toLowerCase();
    const en = strOf(pick(title, 'en_title')).toLowerCase();
    const id = strOf(pick(intro, 'title_id')).toLowerCase();
    if (zh === '作家' || en === 'author' || id === 'author') return true;
  }
  return false;
}

/** user_title_info 铺平：活动称号可以有多个，label 里带底色，icon 里带图片 */
function parseUserTitles(tag: unknown): CommentTitleBadge[] {
  const out: CommentTitleBadge[] = [];
  for (const raw of arrOf(pick(tag, 'user_title_info'))) {
    const title = asRecord(raw);
    if (!title) continue;
    const label = asRecord(parseJSONValue(pick(title, 'label'))) ?? asRecord(pick(title, 'label'));
    const icon = asRecord(parseJSONValue(pick(title, 'icon'))) ?? asRecord(pick(title, 'icon'));
    const text = strOf(pick(label, 'title_text')).trim() || strOf(pick(title, 'zh_title')).trim();
    const iconURL = httpsOf(pick(icon, 'icon_default_url'));
    if (!text && !iconURL) continue;
    const badge: CommentTitleBadge = {
      text,
      enTitle: strOf(pick(title, 'en_title')) || undefined,
      isAuthor: boolOf(pick(title, 'is_author_title')),
      isVip: boolOf(pick(title, 'is_vip_title')),
      vipLevel: titleVipLevel(raw),
    };
    if (iconURL) {
      badge.icon = iconURL;
      const width = numOf(pick(icon, 'icon_width'));
      const height = numOf(pick(icon, 'icon_height'));
      if (width > 0) badge.iconWidth = width;
      if (height > 0) badge.iconHeight = height;
    }
    const bg = strOf(pick(label, 'bg_default_color')).trim();
    if (bg) badge.bgColor = bg;
    const color = strOf(pick(label, 'title_default_color')).trim();
    if (color) badge.color = color;
    out.push(badge);
  }
  return out;
}

/** 佩戴中的贴纸：is_worn 且未过期（-1 表示永久） */
function parseUserSticker(tag: unknown): CommentSticker | null {
  const worn = asRecord(pick(tag, 'sticker'));
  if (!worn || !boolOf(pick(worn, 'is_worn'))) return null;
  const expire = numOf(pick(worn, 'expire_time'));
  if (expire !== -1 && expire * 1000 <= Date.now()) return null;
  const sticker = asRecord(pick(worn, 'sticker'));
  if (!sticker) return null;
  const name = strOf(pick(sticker, 'name')).trim();
  const url = httpsOf(pick(sticker, 'url'));
  if (!name && !url) return null;
  return {
    name,
    bgColor: strOf(pick(sticker, 'bg_color')).trim() || undefined,
    url: url || undefined,
    smallUrl: httpsOf(pick(sticker, 'small_url')) || undefined,
    id: numOf(pick(sticker, 'id')) || undefined,
  };
}

/** 列表根节点：兼容 {data:{...}} 包装、纯对象和 JSON 文本三种回包 */
function payloadRoot(raw: unknown): Rec | null {
  const rec = asRecord(parseJSONValue(raw));
  if (!rec) return null;
  return asRecord(pick(rec, 'data')) ?? rec;
}

/** 评论配图/动图/表情包：content.image_data_list.image_data[] */
function parseCommentImages(common: unknown): ParaComment['images'] {
  const content = pick(common, 'content');
  const imageList = pick(content, 'image_data_list', 'imageDataList');
  const listRec = asRecord(imageList);
  const rawItems = [
    ...arrOf(pick(listRec, 'image_data', 'imageData')),
    ...arrOf(pick(content, 'images', 'image_list', 'imageList')),
  ];
  if (Array.isArray(imageList)) rawItems.push(...imageList);
  const out: ParaComment['images'] = [];
  const seen = new Set<string>();
  for (const raw of rawItems) {
    const item = asRecord(raw);
    if (!item) continue;
    const thumbs = arrOf(pick(item, 'thumb_nails', 'thumbNails'));
    const thumbRec = asRecord(thumbs[0]);
    const full = httpsOf(pick(
      item,
      'dynamic_url', 'dynamicUrl',
      'expand_web_url', 'expandWebUrl',
      'web_url', 'webUrl',
      'origin_url', 'originUrl',
      'web_uri', 'webUri',
      'url',
    ));
    const thumb = httpsOf(pick(
      thumbRec,
      'dynamic_url', 'dynamicUrl',
      'web_url', 'webUrl',
      'origin_url', 'originUrl',
      'url',
    )) || httpsOf(pick(item, 'web_url', 'webUrl', 'expand_web_url', 'expandWebUrl', 'url')) || full;
    const url = full || thumb;
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const width = numOf(pick(item, 'width')) || numOf(pick(thumbRec, 'width'));
    const height = numOf(pick(item, 'height')) || numOf(pick(thumbRec, 'height'));
    const imageType = numOf(pick(item, 'image_type', 'imageType'));
    out.push({
      thumb: thumb || url,
      url,
      width,
      height,
      ...(imageType === 2 ? { sticker: true } : {}),
    });
  }
  return out;
}

/** 一条短剧评论/回复 -> ParaComment */
function buildComment(root: unknown, isReply: boolean): ParaComment {
  // 列表项把本体放在 comment（回复放在 reply）下面，也可能直接就是本体
  const holder = asRecord(root);
  const body = pick(holder, 'comment', 'reply') ?? root;
  const stat = pick(holder, 'stat') ?? pick(body, 'stat');
  const action = pick(holder, 'user_action') ?? pick(body, 'user_action');
  const common = pick(body, 'common');
  const user = pick(common, 'user_info');
  const base = pick(user, 'base_info');
  const tag = pick(user, 'user_tag');
  const expand = pick(body, 'expand');
  const replyToUser = pick(body, 'reply_to_user_info');
  const replyToBase = pick(replyToUser, 'base_info') ?? replyToUser;

  const score = numOf(pick(expand, 'score'));
  const isWriter = dramaWriterOf(tag);
  const vipLevel = dramaVipLevelOf(tag);
  const titleBadges = parseUserTitles(tag);

  return {
    id: strOf(pick(body, 'reply_id')) || strOf(pick(body, 'comment_id')),
    isReply,
    userId: strOf(pick(user, 'user_id')) || strOf(pick(base, 'user_id')),
    serviceId: numOf(pick(common, 'service_id')) || dramaServiceID(numOf(pick(body, 'data_type'))),
    liked: boolOf(pick(action, 'user_digg')),
    text: strOf(deep(common, 'content', 'text')),
    images: parseCommentImages(common),
    time: numOf(pick(common, 'create_timestamp')),
    userName: strOf(pick(base, 'user_name')) || '番茄用户',
    avatar: httpsOf(pick(base, 'user_avatar')),
    isAuthor: isWriter,
    isVip: !!vipLevel,
    isWriter,
    vipLevel,
    titles: titleBadges.map((badge) => badge.text).filter(Boolean),
    titleBadges,
    sticker: parseUserSticker(tag),
    fanRankNum: numOf(pick(tag, 'fan_rank_num')) || undefined,
    fanRankTitle: strOf(pick(tag, 'fan_ranklist_title')) || undefined,
    isOwner: numOf(pick(tag, 'owner_type')) === 2,
    authorReplied: (numOf(pick(body, 'author_reply_time')) || numOf(pick(action, 'author_reply_time')) || numOf(pick(expand, 'author_reply_time'))) > 0,
    pinned: (numOf(pick(body, 'stick_position')) || numOf(pick(action, 'stick_position')) || numOf(pick(expand, 'stick_position'))) > 0,
    diggCount: numOf(pick(stat, 'digg_count')),
    replyCount: numOf(pick(stat, 'reply_count')),
    authorLiked: boolOf(pick(action, 'author')),
    replyTo: strOf(pick(replyToBase, 'user_name')),
    score: score > 0 ? score : undefined,
    scoreSuffix: strOf(pick(expand, 'score_suffix_text')) || undefined,
    canDelete: optionalBoolOf(pick(body, 'can_user_del')),
  };
}

/** 单条评论：给外部直接用的入口 */
export function parseDramaComment(raw: unknown): ParaComment {
  return buildComment(raw, false);
}

export interface DramaCommentPage {
  comments: ParaComment[];
  cursor: string;
  total: number;
  hasMore: boolean;
  /** 上游返回了空包（连 data_list/common_list_info 都没有），可重试 */
  transientEmpty?: boolean;
  /** 服务端要求观看满多久才能评价（秒）；接口缺省时按 App 当前规则 5 分钟 */
  watchThreshold: number;
}

/** 评论列表分页 */
export function parseDramaCommentPage(raw: unknown, pageSize = 100): DramaCommentPage {
  // 实包：{ common_list_info: {cursor,has_more,total}, data_list: [...] }
  const root = payloadRoot(raw) ?? {};
  const info = asRecord(pick(root, 'common_list_info', 'comment_list_info')) ?? root;
  const flat = parseJSONValue(raw);
  const list = arrOf(
    pick(root, 'data_list', 'comment_list', 'comments', 'list', 'item_list')
      ?? (Array.isArray(flat) ? flat : []),
  );
  const comments = list
    .map((item) => buildComment(item, false))
    .filter((c) => c.id || c.text);
  const cursor = strOf(pick(info, 'cursor', 'next_cursor', 'pagination_cursor'))
    || strOf(pick(root, 'cursor', 'next_cursor', 'pagination_cursor'));
  const total = numOf(
    pick(info, 'total', 'total_count', 'comment_count', 'comments_count')
      ?? pick(root, 'total', 'total_count', 'comment_count', 'comments_count')
      ?? pick(pick(root, 'pagination'), 'total'),
  );
  const explicit = pick(info, 'has_more', 'hasMore') ?? pick(root, 'has_more', 'hasMore');
  const hasMore = explicit === undefined
    ? !!cursor || comments.length >= pageSize
    : boolOf(explicit);
  const hasListKey = ['data_list', 'comment_list', 'comments', 'list', 'item_list']
    .some((key) => pick(root, key) !== undefined) || Array.isArray(flat);
  const hasInfoKey = !!pick(root, 'common_list_info', 'comment_list_info', 'extra');
  const transientEmpty = comments.length === 0 && !hasListKey && !hasInfoKey;
  const thresholdRaw = pick(pick(root, 'extra'), 'can_comment_threshold', 'canCommentThreshold');
  const watchThreshold = thresholdRaw === undefined ? 300 : Math.max(0, numOf(thresholdRaw));
  return { comments, cursor, total, hasMore, watchThreshold, transientEmpty };
}

export interface DramaReplyPage {
  replies: ParaComment[];
  cursor: string;
  hasMore: boolean;
  transientEmpty?: boolean;
}

/** 楼中楼回复 */
export function parseDramaReplyPage(raw: unknown): DramaReplyPage {
  // 实包：{ comment: 父评论, reply_list: [...], comment_list_info: {cursor,has_more,total} }
  const root = payloadRoot(raw) ?? {};
  const info = asRecord(pick(root, 'comment_list_info')) ?? root;
  const flat = parseJSONValue(raw);
  const list = arrOf(
    pick(root, 'reply_list', 'replies', 'list', 'item_list')
      ?? (Array.isArray(flat) ? flat : []),
  );
  const replies = list
    .map((item) => buildComment(item, true))
    .filter((c) => c.id || c.text);
  const cursor = strOf(pick(info, 'cursor', 'next_cursor')) || strOf(pick(root, 'cursor', 'next_cursor'));
  const explicit = pick(info, 'has_more', 'hasMore') ?? pick(root, 'has_more', 'hasMore');
  const hasMore = explicit === undefined ? !!cursor : boolOf(explicit);
  const hasListKey = ['reply_list', 'replies', 'list', 'item_list']
    .some((key) => pick(root, key) !== undefined) || Array.isArray(flat);
  const hasInfoKey = !!pick(root, 'comment_list_info');
  const transientEmpty = replies.length === 0 && !hasListKey && !hasInfoKey;
  return { replies, cursor, hasMore, transientEmpty };
}

/** 发表成功后的返回：后端可能已经拍平过一次，也可能下发原始节点 */
export function parseSentComment(raw: unknown): ParaComment | null {
  const flat = asRecord(pick(raw, 'data')) ?? asRecord(raw);
  const isFlat = flat && !pick(flat, 'comment', 'common')
    && (pick(flat, 'text') !== undefined || pick(flat, 'id') !== undefined);
  if (flat && isFlat) {
    const id = strOf(pick(flat, 'id', 'comment_id', 'reply_id'));
    const text = strOf(pick(flat, 'text'));
    if (!id && !text) return null;
    const isWriter = optionalBoolOf(pick(flat, 'isWriter', 'is_writer'))
      ?? boolOf(pick(flat, 'isAuthor', 'is_author'));
    const vipLevel = vipLevelOfValue(pick(flat, 'vipLevel', 'vip_level'))
      ?? (boolOf(pick(flat, 'isVip', 'is_vip')) ? 'vip' : undefined);
    return {
      id,
      isReply: boolOf(pick(flat, 'isReply', 'is_reply')),
      userId: strOf(pick(flat, 'userId', 'user_id')),
      serviceId: numOf(pick(flat, 'serviceId', 'service_id')) || dramaServiceID(numOf(pick(flat, 'dataType', 'data_type'))),
      liked: boolOf(pick(flat, 'liked')),
      text,
      images: arrOf(pick(flat, 'images')) as ParaComment['images'],
      time: numOf(pick(flat, 'time')),
      userName: strOf(pick(flat, 'userName', 'user_name')),
      avatar: httpsOf(pick(flat, 'avatar')),
      isAuthor: isWriter,
      isVip: !!vipLevel,
      isWriter,
      vipLevel,
      titles: arrOf(pick(flat, 'titles')).map((t) => strOf(t)).filter(Boolean),
      diggCount: numOf(pick(flat, 'diggCount', 'digg_count')),
      replyCount: numOf(pick(flat, 'replyCount', 'reply_count')),
      authorLiked: boolOf(pick(flat, 'authorLiked', 'author_liked')),
      replyTo: strOf(pick(flat, 'replyTo', 'reply_to')),
      score: numOf(pick(flat, 'score')),
      scoreSuffix: strOf(pick(flat, 'scoreSuffix', 'score_suffix', 'scoreSuffixText', 'score_suffix_text')),
      canDelete: optionalBoolOf(pick(flat, 'canDelete', 'can_delete', 'can_user_del')),
    };
  }
  const built = buildComment(raw, false);
  return built.id || built.text ? built : null;
}

function recordOfStrings(value: unknown): Record<string, string> {
  const rec = asRecord(value);
  const out: Record<string, string> = {};
  if (!rec) return out;
  for (const [key, val] of Object.entries(rec)) {
    const text = strOf(val);
    if (key.trim() && text) out[key.trim()] = httpsOf(text) || text;
  }
  return out;
}

function entriesOf(value: unknown): DramaTimePointEntry[] {
  const out: DramaTimePointEntry[] = [];
  for (const item of arrOf(value)) {
    const itemId = strOf(pick(item, 'item_id', 'itemId'));
    if (!itemId) continue;
    out.push({
      itemId,
      startPara: numOf(pick(item, 'start_para', 'startPara')),
      startTime: numOf(pick(item, 'start_time', 'startTime')),
      endTime: numOf(pick(item, 'end_time', 'endTime')),
    });
  }
  return out.sort((a, b) => a.startTime - b.startTime || a.startPara - b.startPara);
}

function mapOfEntries(value: unknown): Record<string, DramaTimePointEntry[]> {
  const rec = asRecord(value);
  const out: Record<string, DramaTimePointEntry[]> = {};
  if (!rec) return out;
  for (const [key, val] of Object.entries(rec)) {
    const list = entriesOf(val);
    if (key.trim() && list.length) out[key.trim()] = list;
  }
  return out;
}

function mapOfLists(value: unknown): Record<string, string[]> {
  const rec = asRecord(value);
  const out: Record<string, string[]> = {};
  if (!rec) return out;
  for (const [key, val] of Object.entries(rec)) {
    const list = arrOf(val)
      .map((item) => strOf(pick(item, 'video_id', 'videoId')) || strOf(item))
      .filter(Boolean);
    if (key.trim() && list.length) out[key.trim()] = list;
  }
  return out;
}

function seriesIdsOfNovelToVideo(value: unknown): string[] {
  const rec = asRecord(value);
  const out: string[] = [];
  if (!rec) return out;
  for (const rawList of Object.values(rec)) {
    for (const item of arrOf(rawList)) {
      const seriesId = strOf(pick(item, 'series_id', 'seriesId'));
      if (seriesId && !out.includes(seriesId)) out.push(seriesId);
    }
  }
  return out;
}

/**
 * 把 NovelToVideoMap（章节 → 剧集）翻成 剧集 → 章节，补上服务端不给的反表。
 *
 * 实测 7.3.x 画像只下发 NovelToVideoMap（key 是原著 item_id，value 里带
 * series_id / video_id / start_para），VideoToNovelMap 恒为空。
 * 前端原本只读正表，于是「本集原著」永远查不到，只能退到「查看原著」跳第一章。
 * 同一集可能被多个章节引用（一段剧情横跨几章），按 start_para 排序后全保留。
 */
function invertNovelToVideo(novelToVideo: Record<string, string[]>): Record<string, DramaTimePointEntry[]> {
  const out: Record<string, DramaTimePointEntry[]> = {};
  for (const [itemId, videos] of Object.entries(novelToVideo)) {
    for (const videoId of videos) {
      if (!videoId) continue;
      const list = out[videoId] ?? (out[videoId] = []);
      if (list.some((entry) => entry.itemId === itemId)) continue;
      list.push({ itemId, startPara: 0, startTime: 0, endTime: 0 });
    }
  }
  return out;
}

/** dramaTimePoint(bookId) 原始 data -> 归一化映射表 */
export function parseDramaTimePoint(raw: unknown): DramaTimePointMap {
  const root = payloadRoot(raw) ?? {};
  const novelToVideo = mapOfLists(pick(root, 'NovelToVideoMap', 'novel_to_video_map'));
  // 正表优先；服务端只给反表时（7.3.x 实测如此）用反表推导出正表
  const videoToNovel = {
    ...invertNovelToVideo(novelToVideo),
    ...mapOfEntries(pick(root, 'VideoToNovelMap', 'video_to_novel_map')),
    ...mapOfEntries(pick(root, 'TtvVideoToNovelMap', 'ttv_video_to_novel_map')),
  };
  return {
    hasTtvInfo: boolOf(pick(root, 'has_ttv_info', 'hasTtvInfo')),
    matchVideoId: strOf(pick(root, 'match_video_id', 'matchVideoId')),
    seriesIds: seriesIdsOfNovelToVideo(pick(root, 'NovelToVideoMap', 'novel_to_video_map')),
    videoCover: recordOfStrings(pick(root, 'video_cover_map', 'videoCoverMap')),
    videoToNovel,
    novelToVideo,
  };
}

/** 映射表里有没有拿到可跳的剧：match_video_id 或封面表任一条都算 */
export function dramaSeriesIdOf(map: DramaTimePointMap | null): string {
  if (!map) return '';
  if (map.matchVideoId) return map.matchVideoId;
  const first = Object.keys(map.videoCover)[0];
  if (first) return first;
  return Object.keys(map.videoToNovel)[0] || '';
}
