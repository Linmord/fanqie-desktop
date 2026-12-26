/**
 * 前端唯一的数据通道：把界面上的调用转成 fanqie-server 的 WebSocket 请求。
 *
 * 网关地址与令牌：托管时由 fanqie-server 把 window.__FANQIE_WS__ 注入 index.html；
 * vite dev 时页面在 5173、网关默认在 8787，令牌用 ?token= 或 localStorage 里的值。
 */
import type { AppPaths, CacheResource, CacheStat, DeviceInfo, DeviceRegistration, UpdateInfo,
  Appearance,
  AudioNarration,
  AudioTimepoint,
  AudioTone,
  Book,
  Bookmark,
  BookshelfItem,
  Chapter,
  ChapterContent,
  CommentPage,
  CustomFont,
  DramaPlay,
  FanqieUser,
  NarrationCue,
  NarrationEpisode,
  NarrationEpisodeLocation,
  NarrationScript,
  NarrationTextCacheState,
  OfflineItem,
  ParaComment,
  QrcodeStatus,
  RankBoardMeta,
  RankBoardResult,
  ReaderSettings,
  ReplyPage,
  SearchResult,
  ShelfGroups,
} from '@/types';
import type { AudioCacheClearResult, AudioCacheStats } from '@/services/audioLocal';
import { toggleNativeFullscreenViaBridge, type NativeFullscreenBridge } from './fullscreenFlow.ts';

interface Boot {
  token?: string;
  path?: string;
  base?: string;
}

/** 桌面壳注入的真全屏桥（复用 fullscreenFlow 的权威接口）；浏览器里没有，返回 null */
type ShellFullscreenBridge = NativeFullscreenBridge;

function shellBridge(): ShellFullscreenBridge | null {
  const shell = (window as unknown as {
    __FANQIE_SHELL__?: {
      fullscreen?: (on: boolean) => Promise<boolean>;
      isFullscreen?: () => Promise<boolean>;
      toggle?: () => Promise<boolean>;
    };
  }).__FANQIE_SHELL__;
  if (!shell || typeof shell.fullscreen !== 'function' || typeof shell.isFullscreen !== 'function') {
    return null;
  }
  return {
    // 用 then 包住同步抛错，桥注入异常时按 Promise 拒绝处理，不让调用方拿到半截结果
    fullscreen: (on: boolean) => Promise.resolve().then(() => shell.fullscreen!(on)),
    isFullscreen: () => Promise.resolve().then(() => shell.isFullscreen!()),
    toggle: typeof shell.toggle === 'function'
      ? () => Promise.resolve().then(() => shell.toggle!())
      : undefined,
  };
}

/** 最近一次从壳（绑定返回值 / fanqie:fullscreen 事件）确认的原生全屏状态；仅作查询失败时的兜底 */
let lastNativeFullscreen: boolean | null = null;

const boot: Boot = (typeof window !== 'undefined'
  ? (window as unknown as { __FANQIE_WS__?: Boot }).__FANQIE_WS__
  : undefined) ?? {};
const TOKEN_KEY = 'fanqie.ws.token';
const BASE_KEY = 'fanqie.ws.base';
const DEV_BASE = 'http://127.0.0.1:8787';
/** 单次调用最多等这么久，网关在后台拉数据时不至于让界面永远转圈 */
const TIMEOUT = 60000;

function resolveBase(): string {
  if (boot.base) return boot.base;
  // 由 fanqie-server 托管时页面与网关同源
  if (boot.token) return location.origin;
  return localStorage.getItem(BASE_KEY) || DEV_BASE;
}

/**
 * 只读令牌解析：按与 resolveToken 相同的来源优先级（壳注入 -> URL ?token= -> localStorage）
 * 取当前令牌，不写存储；供 Node 单测与媒体请求拼 ?token= 复用。
 */
export function readAuthToken(): string {
  if (boot.token) return boot.token;
  try {
    if (typeof location !== 'undefined' && location) {
      const fromQuery = new URLSearchParams(location.search).get('token');
      if (fromQuery) return fromQuery;
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem(TOKEN_KEY) || '';
    }
  } catch {
    /* ignore */
  }
  return '';
}

function resolveToken(): string {
  const token = readAuthToken();
  if (!token) return '';
  try {
    if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* ignore */
  }
  return token;
}

function wsURL(): string {
  const url = new URL(resolveBase());
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = boot.path || '/ws';
  const token = resolveToken();
  url.search = token ? `?token=${encodeURIComponent(token)}` : '';
  return url.toString();
}

type Waiter = {
  ok: (value: unknown) => void;
  fail: (err: Error) => void;
  timer: number;
};

type RpcErrorPayload = {
   message?: string;
   code?: string | number;
   data?: unknown;
};

let sock: WebSocket | null = null;
let connecting: Promise<WebSocket> | null = null;
let seq = 0;
const waiting = new Map<string, Waiter>();
const listeners = new Map<string, Set<(data: unknown) => void>>();

function fanout(event: string, data: unknown) {
  const set = listeners.get(event);
  if (!set) return;
  for (const cb of [...set]) {
    try {
      cb(data);
    } catch (err) {
      console.error(`事件 ${event} 的处理器抛错`, err);
    }
  }
}

function receive(raw: string) {
  let msg: {
    id?: string;
    ok?: boolean;
    result?: unknown;
    error?: RpcErrorPayload | string;
    code?: string | number;
    event?: string;
    data?: unknown;
  };
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  if (typeof msg.event === 'string') {
    fanout(msg.event, msg.data);
    return;
  }
  const waiter = waiting.get(String(msg.id));
  if (!waiter) return;
  waiting.delete(String(msg.id));
  window.clearTimeout(waiter.timer);
  if (msg.ok) waiter.ok(msg.result);
  else {
    const payload = typeof msg.error === 'object' ? msg.error : null;
    const message = typeof msg.error === 'string'
      ? msg.error
      : payload?.message || '本地服务返回失败';
    const error = new Error(message) as Error & { code?: string | number; data?: unknown };
    const code = payload?.code ?? msg.code;
    if (code !== undefined) error.code = code;
    if (payload?.data !== undefined || msg.data !== undefined) error.data = payload?.data ?? msg.data;
    waiter.fail(error);
  }
}

function dropPending(reason: string) {
  for (const [id, waiter] of waiting) {
    window.clearTimeout(waiter.timer);
    waiter.fail(new Error(reason));
    waiting.delete(id);
  }
}

function connect(): Promise<WebSocket> {
  if (sock && sock.readyState === WebSocket.OPEN) return Promise.resolve(sock);
  if (connecting) return connecting;

  const pending = new Promise<WebSocket>((resolve, reject) => {
    let ws: WebSocket;
    try {
      ws = new WebSocket(wsURL());
    } catch (err) {
      connecting = null;
      reject(new Error(`连不上本地服务：${(err as Error).message}`));
      return;
    }
    const timer = window.setTimeout(() => {
      connecting = null;
      try {
        ws.close();
      } catch {
        /* 关不掉也无所谓，下面按超时处理 */
      }
      reject(new Error('连接本地服务超时，fanqie-server 可能没启动'));
    }, 8000);
    ws.onopen = () => {
      window.clearTimeout(timer);
      sock = ws;
      connecting = null;
      resolve(ws);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') receive(ev.data);
    };
    ws.onerror = () => {
      window.clearTimeout(timer);
      connecting = null;
      // 不把本地地址甩到界面上：用户只需要知道该去启动服务
      reject(new Error('连不上本地服务，检查 fanqie-server 是否在运行'));
    };
    ws.onclose = () => {
      window.clearTimeout(timer);
      if (sock === ws) sock = null;
      connecting = null;
      dropPending('与本地服务的连接已断开');
    };
  });

  connecting = pending;
  return pending;
}

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const ws = await connect();
  const id = String(++seq);
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      waiting.delete(id);
      reject(new Error(`${method} 超时`));
    }, TIMEOUT);
    waiting.set(id, { ok: (value) => resolve(value as T), fail: reject, timer });
    try {
      ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      window.clearTimeout(timer);
      waiting.delete(id);
      reject(err as Error);
    }
  });
}

// ---- NativeAPI ----

export const ws: NativeAPI = {
  search: (query, page) => call<SearchResult>('search', { query, page }),
  bookDetail: (bookId) => call<Book | null>('bookDetail', { bookId }),
  chapters: (bookId) => call<Chapter[]>('chapters', { bookId }),
  chapterContent: (itemId, force, comicQuality) =>
    call<ChapterContent>('chapterContent', {
      itemId,
      ...(force ? { force: true } : {}),
      ...(comicQuality ? { comicQuality } : {}),
    }),

  commentStats: (itemId) => call<Record<string, number>>('commentStats', { itemId }),
  commentList: (itemId, bookId, paraIndex, cursor = '', sort = 1) =>
    call<CommentPage>('commentList', { itemId, bookId, paraIndex, cursor, sort }),
  commentReplies: (commentId, cursor = '') => call<ReplyPage>('commentReplies', { commentId, cursor }),
  commentAdd: (itemId, bookId, paraIndex, paraText, text) =>
    call<ParaComment>('commentAdd', { itemId, bookId, paraIndex, paraText, text }),
  commentReply: (itemId, bookId, paraIndex, paraText, rootId, toUserId, text, toReplyId = '') =>
    call<ParaComment>('commentReply', { itemId, bookId, paraIndex, paraText, rootId, toUserId, text, toReplyId }),
  commentDigg: (bookId, id, like, isReply, serviceId) =>
    call<void>('commentDigg', { bookId, id, like, isReply, serviceId }),
  commentEmojis: () => call<Record<string, string>>('commentEmojis'),

  audioTones: (bookId) => call<AudioTone[]>('audioTones', { bookId }),
  audioOrigin: (bookId) => call('audioOrigin', { bookId }) as Promise<{
    novelId: string;
    audioBookId: string;
    fromAudio: boolean;
  }>,
  audioPlayInfo: (itemId, toneId) => call<{ url: string; backupUrl: string }>('audioPlayInfo', { itemId, toneId }),
  audioTimepoints: (bookId, itemId, toneId) => call<AudioTimepoint[]>('audioTimepoints', { bookId, itemId, toneId }),
  audioNarration: (bookId, itemId, abookId) =>
    call<AudioNarration>('audioNarration', { bookId, itemId, abookId }),
  narrationCatalog: (abookId) =>
    call<NarrationEpisode[]>('narrationCatalog', { abookId }),
  narrationScript: (abookId, itemId) =>
    call<NarrationScript>('narrationScript', { abookId, itemId }),
  narrationCues: (abookId, itemId) =>
    call<NarrationCue[]>('narrationCues', { abookId, itemId }),
  narrationEpisodeLocation: (abookId, itemId) =>
    call<NarrationEpisodeLocation>('narrationEpisodeLocation', { abookId, itemId }),
  cacheNarrationText: (abookId, itemId) =>
    call<NarrationTextCacheState>('cacheNarrationText', { abookId, itemId }),
  preheatNarrationNext: (abookId, itemId) =>
    call<{ queued: number; itemIds: string[] }>('preheatNarrationNext', { abookId, itemId }),
  audioCacheStats: (bookId, chapterIds, toneId, scope = 'chapters') =>
    call<AudioCacheStats>('audioCacheStats', { bookId, chapterIds, toneId, scope }),
  audioCacheClear: (bookId, chapterIds, toneId, keepItemId = '', scope = 'chapters') =>
    call<AudioCacheClearResult>('audioCacheClear', { bookId, chapterIds, toneId, keepItemId, scope }),

  categories: () => call<{ id: string; name: string; children: { id: string; name: string }[] }[]>('categories'),
  ranking: (rankId = '', page = 0) => call<SearchResult>('ranking', { rankId, page }),
  recommend: () => call<{ title: string; books: Book[] }[]>('recommend'),
  rankBoards: () => call<RankBoardMeta[]>('rankBoards'),
  rankBoard: (id, limit = 0) => call<RankBoardResult>('rankBoard', { id, limit }),
  dramaPlay: (seriesId, videoId = '', quality = '') =>
    call<DramaPlay>('dramaPlay', { seriesId, videoId, quality }),
  offlineDramaPlay: (seriesId, videoId = '', quality = '') =>
    call<DramaPlay>('offlineDramaPlay', { seriesId, videoId, quality }),
  dramaResolutions: (videoId) =>
    call<{ resolutions: import('@/types').DramaResolution[]; defaultResolution?: string }>(
      'dramaResolutions',
      { videoId },
    ),
  dramaRecommendations: (seriesId) =>
    call<{ items: import('@/types').DramaRecommendation[] }>('dramaRecommendations', { seriesId }),
  dramaLike: (videoId, like) => call<void>('dramaLike', { videoId, like }),
  dramaCached: (videoIds, quality = '') =>
    call<{ items: import('@/types').DramaCachedFile[] }>('dramaCached', { videoIds, quality }),
  dramaDownload: (videoId, meta) =>
    call<import('@/types').DramaDownloadState>('dramaDownload', { videoId, ...(meta || {}) }),
  dramaDownloadStatus: (videoId, quality = '') =>
    call<import('@/types').DramaDownloadState>('dramaDownloadStatus', { videoId, quality }),
  dramaDownloadStatuses: (videoIds, quality = '') =>
    call<{ items: import('@/types').DramaDownloadState[] }>('dramaDownloadStatuses', { videoIds, quality }),
  dramaDownloadCancel: (videoId, quality = '') =>
    call<import('@/types').DramaDownloadState>('dramaDownloadCancel', { videoId, quality }),
  dramaDanmaku: (videoId, seriesId, startOffsetTime = 0, durationSeconds = 0, cursor = '') =>
    call<{ items: unknown[]; cursor?: string; hasMore?: boolean }>('dramaDanmaku', {
      videoId,
      seriesId,
      startOffsetTime,
      durationSeconds,
      cursor,
    }),
  dramaCommentFeed: (targetId, kind, count = 100, cursor = '') =>
    call<unknown>('dramaCommentFeed', { targetId, kind, count, cursor }),
  dramaReplyFeed: (commentId, groupId, count = 20, cursor = '') =>
    call<unknown>('dramaReplyFeed', { commentId, groupId, count, cursor }),
  dramaTimePoint: (bookId, seriesId) => call<unknown>('dramaTimePoint', { bookId, seriesId }),
  dramaProbe: (seriesId) => call<unknown>('dramaProbe', { seriesId }),
  dramaProbeBatch: (seriesIds) => call<unknown>('dramaProbeBatch', { seriesIds }),
  dramaSeasons: (seriesId) => call<unknown>('dramaSeasons', { seriesId }),
  dramaEmoticon: (bookId = '') =>
    call<{ emojis: Record<string, string> }>('dramaEmoticon', { bookId }),
  dramaCommentAdd: (targetId, kind, seriesId, text, score = 0, watchSeconds = 0) =>
    call<unknown>('dramaCommentAdd', { targetId, kind, seriesId, text, score, watchSeconds }),
  dramaCommentDelete: (commentId, serviceId) => call<unknown>('dramaCommentDelete', { commentId, serviceId }),
  dramaDanmakuAdd: (videoId, seriesId, text, offset = 0) =>
    call<unknown>('dramaDanmakuAdd', { videoId, seriesId, text, offset }),
  dramaReplyAdd: (groupId, rootId, toUserId, toReplyId, text) =>
    call<unknown>('dramaReplyAdd', { groupId, rootId, toUserId, toReplyId, text }),

  getBookshelf: () => call<BookshelfItem[]>('getBookshelf'),
  addToBookshelf: (item) => call<BookshelfItem[]>('addToBookshelf', { item }),
  removeFromBookshelf: (bookId) => call<BookshelfItem[]>('removeFromBookshelf', { bookId }),
  updateBookshelfItem: (bookId, data) => call<BookshelfItem[]>('updateBookshelfItem', { bookId, data }),
  replaceBookshelf: (items) => call<BookshelfItem[]>('replaceBookshelf', { items }),
  getShelfGroups: () => call<ShelfGroups>('getShelfGroups'),
  saveShelfGroups: (groups) => call<ShelfGroups>('saveShelfGroups', { groups }),

  getBookmarks: (bookId) => call<Bookmark[]>('getBookmarks', { bookId }),
  saveBookmarks: (bookId, list) => call<Bookmark[]>('saveBookmarks', { bookId, list }),

  getQrcode: () => call<{ token: string; image: string; expireTime: number }>('getQrcode'),
  checkQrcode: (token) => call<QrcodeStatus>('checkQrcode', { token }),
  getUser: () => call<FanqieUser | null>('getUser'),
  listAccounts: () => call<import('@/types').AccountInfo[]>('listAccounts'),
  switchAccount: (accountId) => call<import('@/types').AccountInfo>('switchAccount', { accountId }),
  removeAccount: (accountId) => call<{ ok: boolean }>('removeAccount', { accountId }),
  cancelLogin: () => call<{ ok: boolean }>('cancelLogin'),
  logout: () => call<void>('logout'),
  history: () => call<BookshelfItem[]>('history'),
  getCloudShelf: () => call<BookshelfItem[]>('getCloudShelf'),
  addToCloudShelf: (bookId) => call<void>('addToCloudShelf', { bookId }),
  removeFromCloudShelf: (bookId, bookType = '0') =>
    call<void>('removeFromCloudShelf', { bookId, bookType }),
  addVideoToCloudShelf: (seriesId) => call<void>('addVideoToCloudShelf', { seriesId }),
  removeVideoFromCloudShelf: (seriesId) => call<void>('removeVideoFromCloudShelf', { seriesId }),
  updateCloudProgress: (bookId, itemId, index, progress) =>
    call<void>('updateCloudProgress', { bookId, itemId, index, progress }),
  updateVideoCloudProgress: (seriesId, videoId, index, positionMs, cumulativeMs, totalMs, episodeCount) =>
    call<void>('updateVideoCloudProgress', {
      seriesId,
      videoId,
      index,
      positionMs,
      cumulativeMs,
      totalMs,
      episodeCount,
    }),

  // 离线下载：正文由网关批量拉取落盘，这里只要状态
  offlineList: () => call<OfflineItem[]>('offlineList'),
  offlineDramaEnriching: () => call<boolean>('offlineDramaEnriching'),
  offlineStatus: (bookId) => call<OfflineItem | null>('offlineStatus', { bookId }),
  offlineDownload: (bookId, title = '', opts) =>
    call<OfflineItem>('offlineDownload', { bookId, title, ...(opts || {}) }),
  chapterCached: (bookId) => call<string[]>('chapterCached', { bookId }),
  offlineCancel: (bookId) => call<OfflineItem>('offlineCancel', { bookId }),
  offlineRemove: (bookId) => call<void>('offlineRemove', { bookId }),

  // 设置页：数据目录 / 缓存统计与清理
  appPaths: () => call<AppPaths>('appPaths'),
  cacheStats: () => call<CacheStat[]>('cacheStats'),
  cacheResources: (kind) => call<CacheResource[]>('cacheResources', { kind }),
  clearCacheEntries: (kind, keys) =>
    call<{ removed: number; bytes: number }>('clearCacheEntries', { kind, keys }),
  clearCache: (kind) => call<{ removed: number; bytes: number }>('clearCache', { kind }),
  setDataDir: (dir) => call<{ moved: number; root: string }>('setDataDir', { dir }),
  deviceRegistration: () => call<DeviceRegistration>('deviceRegistration'),
  renewDevice: () => call<DeviceRegistration>('renewDevice'),
  updateDeviceProfile: (profile) => call<DeviceInfo>('updateDeviceProfile', { profile }),
  setDeviceIdentity: (deviceId, installId) =>
    call<DeviceInfo>('setDeviceIdentity', { deviceId, installId }),

  // 版本与更新：网关去公开仓比对版本号，前端只负责显示
  checkUpdate: () => call<UpdateInfo>('checkUpdate'),
  appVersion: () => call<{ version: string; repo?: string; page?: string }>('appVersion'),

  getAppState: () => call<Record<string, unknown>>('getAppState'),
  saveAppState: (state) => call<Record<string, unknown>>('saveAppState', { state }),
  getBackgroundImage: () => call<{ data: string }>('getBackgroundImage'),
  saveBackgroundImage: (dataBase64) =>
    call<{ saved: boolean; bytes?: number }>('saveBackgroundImage', { data: dataBase64 }),
  removeBackgroundImage: () =>
    call<{ removed: boolean }>('removeBackgroundImage'),
  getSettings: () => call<ReaderSettings>('getSettings'),
  saveSettings: (settings) => call<ReaderSettings>('saveSettings', { settings }),
  fontList: () => call<CustomFont[]>('fontList'),
  fontImport: (name, dataBase64) => call<CustomFont>('fontImport', { name, data: dataBase64 }),
  fontData: (id) => call<{ data: string }>('fontData', { id }),
  fontRemove: (id) => call<CustomFont[]>('fontRemove', { id }),
  getAppearance: () => call<Appearance>('getAppearance'),
  setAppearance: (mode) => call<Appearance>('setAppearance', { mode }),
  // 网页里没有全局快捷键，界面会据此把老板键显示成不可用
  bossKeyRegistered: () => Promise.resolve(false),

  // 桌面壳会把窗口本身切进系统级全屏（去边框铺满显示器），网页全屏只能铺满窗体，
  // 所以优先走壳注入的桥；浏览器里没有桥时退回 document.requestFullscreen。
  isFullScreen: async () => {
    const bridge = shellBridge();
    if (bridge) {
      try {
        const on = !!(await bridge.isFullscreen());
        lastNativeFullscreen = on;
        return on;
      } catch {
        // 桥查询失败不能静默当 false：先用最近确认状态兜底，再退回 document 全屏
        if (lastNativeFullscreen !== null) return lastNativeFullscreen;
      }
    }
    return !!document.fullscreenElement;
  },
  toggleFullScreen: async () => {
    const bridge = shellBridge();
    if (bridge) {
      const outcome = await toggleNativeFullscreenViaBridge(bridge);
      const actual = outcome.state !== null
        ? outcome.state
        : !!(await bridge.isFullscreen().catch(() => lastNativeFullscreen ?? false));
      lastNativeFullscreen = actual;
      return actual;
    }
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    const actual = !!document.fullscreenElement;
    lastNativeFullscreen = actual;
    return actual;
  },
  // 指定方向而不是切换：播放器要同时管「元素全屏」和「窗口全屏」，
  // 各自 toggle 很容易一半成功一半失败，最后状态对不上。
  // 返回桥/文档确认的实际状态，绝不把目标值当成已生效结果。
  setFullScreen: async (on: boolean) => {
    const bridge = shellBridge();
    if (bridge) {
      const result = await bridge.fullscreen(on);
      const actual = typeof result === 'boolean'
        ? result
        : !!(await bridge.isFullscreen().catch(() => lastNativeFullscreen ?? on));
      lastNativeFullscreen = actual;
      return actual;
    }
    if (on) {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    } else if (document.fullscreenElement) {
      await document.exitFullscreen();
    }
    const actual = !!document.fullscreenElement;
    lastNativeFullscreen = actual;
    return actual;
  },
  onFullScreenChange: (cb) => {
    const listener = () => cb(!!document.fullscreenElement);
    const shellListener = (event: Event) => {
      const detail = !!(event as CustomEvent).detail;
      lastNativeFullscreen = detail;
      cb(detail);
    };
    document.addEventListener('fullscreenchange', listener);
    window.addEventListener('fanqie:fullscreen', shellListener);
    return () => {
      document.removeEventListener('fullscreenchange', listener);
      window.removeEventListener('fanqie:fullscreen', shellListener);
    };
  },
};

/** 主窗口加载时调一次，把注入或 URL 里的令牌落到 localStorage，之后刷新不用再带 ?token= */
export function rememberToken() {
  resolveToken();
}
