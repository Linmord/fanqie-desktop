import { ws } from './ws';
import type { AudioCacheClearResult, AudioCacheStats } from './audioLocal';
import type { NarrationTextCacheState } from '@/types';

const noop = () => Promise.resolve({ books: [], total: 0, hasMore: false });
const noopNull = () => Promise.resolve(null);
const noopArr = () => Promise.resolve([]);
const noopSettings = () => Promise.resolve({
  fontSize: 18,
  lineHeight: 1.8,
  pageWidth: 720,
  theme: 'auto' as const,
  fontFamily: 'serif' as const,
  readingMode: 'scroll' as const,
  paraSpacing: 0.6,
  indent: true,
  readerZoom: 1,
  comicZoom: 1,
  followAudio: true,
  followAudioAuto: true,
  comicMode: 'vertical' as const,
  comicWidth: 0,
  autoReadMs: 3000,
  comicPreload: 1,
  comicView: 'natural' as const,
  comicQuality: 'high' as const,
});

const fallback: NativeAPI = {
  getAppState: () => Promise.resolve({}),
  saveAppState: (state) => Promise.resolve(state),
  getBackgroundImage: () => Promise.resolve({ data: '' }),
  saveBackgroundImage: () => Promise.resolve({ saved: false }),
  removeBackgroundImage: () => Promise.resolve({ removed: false }),
  search: noop,
  bookDetail: noopNull,
  chapters: noopArr,
  chapterContent: () => Promise.resolve({ content: '', fontCss: '' }),
  commentStats: () => Promise.resolve({}),
  commentList: () => Promise.resolve({ comments: [], cursor: '', hasMore: false, total: 0 }),
  commentReplies: () => Promise.resolve({ replies: [], cursor: '', hasMore: false }),
  commentAdd: () => Promise.reject(new Error('请在桌面客户端中发段评')),
  commentReply: () => Promise.reject(new Error('请在桌面客户端中回复')),
  commentDigg: () => Promise.reject(new Error('请在桌面客户端中点赞')),
  commentEmojis: () => Promise.resolve({}),
  audioTones: noopArr,
  audioOrigin: () => Promise.resolve({ novelId: '', audioBookId: '', fromAudio: false }),
  audioPlayInfo: () => Promise.reject(new Error('请在桌面客户端中听书')),
  audioTimepoints: noopArr,
  audioNarration: () => Promise.reject(new Error('请在桌面客户端中听书')),
  narrationCatalog: noopArr,
  narrationScript: () => Promise.reject(new Error('请在桌面客户端中查看主播稿')),
  narrationCues: noopArr,
  narrationEpisodeLocation: () => Promise.resolve({ marks: [] }),
  cacheNarrationText: () => Promise.resolve({ abookId: '', itemId: '', script: false, cues: false }),
  preheatNarrationNext: () => Promise.resolve({ queued: 0, itemIds: [] }),
  categories: () => Promise.resolve([]),
  ranking: noop,
  recommend: noopArr,
  rankBoards: noopArr,
  rankBoard: (id) => Promise.resolve({ id, name: '', desc: '', books: [], total: 0, hasMore: false }),
  dramaPlay: () => Promise.reject(new Error('请在桌面客户端中看短剧')),
  offlineDramaPlay: () => Promise.reject(new Error('当前客户端不支持离线全剧播放')),
  dramaRecommendations: () => Promise.resolve({ items: [] }),
  dramaLike: () => Promise.reject(new Error('请在桌面客户端中点赞短剧')),
  dramaCommentFeed: () => Promise.resolve({}),
  dramaReplyFeed: () => Promise.resolve({}),
  dramaTimePoint: () => Promise.resolve({}),
  dramaProbe: () => Promise.resolve({ playable: false }),
  dramaSeasons: () => Promise.reject(new Error('请在桌面客户端中查看短剧合集季列表')),
  dramaEmoticon: () => Promise.resolve({ emojis: {} }),
  dramaCommentAdd: () => Promise.reject(new Error('请在桌面客户端中发表短剧评论')),
  dramaCommentDelete: () => Promise.reject(new Error('请在桌面客户端中删除短剧评论')),
  dramaDanmakuAdd: () => Promise.reject(new Error('请在桌面客户端中发送弹幕')),
  dramaReplyAdd: () => Promise.reject(new Error('请在桌面客户端中回复短剧评论')),
  getBookshelf: noopArr,
  addToBookshelf: noopArr as NativeAPI['addToBookshelf'],
  removeFromBookshelf: noopArr as NativeAPI['removeFromBookshelf'],
  updateBookshelfItem: noopArr as NativeAPI['updateBookshelfItem'],
  replaceBookshelf: (items) => Promise.resolve(items),
  getShelfGroups: () => Promise.resolve({ groups: [], books: {} }),
  saveShelfGroups: (groups) => Promise.resolve(groups),
  getQrcode: () => Promise.reject(new Error('请在桌面客户端中登录')),
  checkQrcode: () => Promise.resolve({ status: 'new' as const }),
  getUser: noopNull,
  logout: () => Promise.resolve(),
  history: noopArr,
  getCloudShelf: noopArr,
  addToCloudShelf: () => Promise.resolve(),
  removeFromCloudShelf: () => Promise.resolve(),
  addVideoToCloudShelf: () => Promise.resolve(),
  removeVideoFromCloudShelf: () => Promise.resolve(),
  updateCloudProgress: () => Promise.resolve(),
  updateVideoCloudProgress: () => Promise.resolve(),
  getBookmarks: noopArr,
  saveBookmarks: (_id, list) => Promise.resolve(list),
  getSettings: noopSettings,
  saveSettings: noopSettings as NativeAPI['saveSettings'],
  fontList: noopArr,
  fontImport: () => Promise.reject(new Error('请在桌面客户端中导入字体')),
  fontData: () => Promise.reject(new Error('请在桌面客户端中使用导入的字体')),
  fontRemove: noopArr,
  getAppearance: () => Promise.resolve('system' as const),
  setAppearance: (mode) => Promise.resolve(mode),
  bossKeyRegistered: () => Promise.resolve(true),
  // 浏览器里预览时退回网页全屏
  isFullScreen: () => Promise.resolve(!!document.fullscreenElement),
  toggleFullScreen: async () => {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
    return !!document.fullscreenElement;
  },
  setFullScreen: async (on: boolean) => {
    if (on) {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
    } else if (document.fullscreenElement) {
      await document.exitFullscreen();
    }
    return !!document.fullscreenElement;
  },
  onFullScreenChange: (cb) => {
    const listener = () => cb(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', listener);
    return () => document.removeEventListener('fullscreenchange', listener);
  },
};

// 前端始终通过 fanqie-server 的 WebSocket 协议取数据；没有 WebSocket 的环境退回空实现，
// 两者实现的都是同一份 NativeAPI，页面代码无需区分环境。
// 后端只有 Go 写的 fanqie-server 一个；没有 WebSocket 的环境（如静态预览）退回空实现
const api = typeof WebSocket === 'undefined' ? fallback : ws;

export const search = api.search.bind(api);
export const bookDetail = api.bookDetail.bind(api);
export const chapters = api.chapters.bind(api);
export const chapterContent = api.chapterContent.bind(api);
export const commentStats = api.commentStats.bind(api);
export const commentList = api.commentList.bind(api);
export const commentReplies = api.commentReplies.bind(api);
export const commentAdd = api.commentAdd.bind(api);
export const commentReply = api.commentReply.bind(api);
export const commentDigg = api.commentDigg.bind(api);
export const audioTones = api.audioTones.bind(api);
export const audioOrigin = (bookId: string): Promise<{
  novelId: string;
  audioBookId: string;
  fromAudio: boolean;
}> => api.audioOrigin
  ? api.audioOrigin(bookId)
  : Promise.resolve({ novelId: '', audioBookId: '', fromAudio: false });
export const audioPlayInfo = api.audioPlayInfo.bind(api);
export const audioTimepoints = api.audioTimepoints.bind(api);
export const audioNarration = api.audioNarration.bind(api);
export const narrationCatalog = (abookId: string) =>
  api.narrationCatalog ? api.narrationCatalog(abookId) : Promise.reject(new Error('当前客户端不支持主播分集目录'));
export const narrationScript = (abookId: string, itemId: string) =>
  api.narrationScript ? api.narrationScript(abookId, itemId) : Promise.reject(new Error('当前客户端不支持主播口播稿'));
export const narrationCues = (abookId: string, itemId: string) =>
  api.narrationCues ? api.narrationCues(abookId, itemId) : Promise.reject(new Error('当前客户端不支持主播字幕'));
export const narrationEpisodeLocation = (abookId: string, itemId: string) =>
  api.narrationEpisodeLocation
    ? api.narrationEpisodeLocation(abookId, itemId)
    : Promise.reject(new Error('当前客户端不支持主播章节映射'));
export const cacheNarrationText = (abookId: string, itemId: string): Promise<NarrationTextCacheState> =>
  api.cacheNarrationText
    ? api.cacheNarrationText(abookId, itemId)
    : Promise.resolve({ abookId, itemId, script: false, cues: false, pending: false });
export const preheatNarrationNext = (abookId: string, itemId: string) =>
  api.preheatNarrationNext
    ? api.preheatNarrationNext(abookId, itemId)
    : Promise.resolve({ queued: 0, itemIds: [] });
export const canAudioCache = typeof api.audioCacheStats === 'function' && typeof api.audioCacheClear === 'function';
export const audioCacheStats = (bookId: string, chapterIds: string[], toneId: string, scope: 'chapters' | 'episodes' = 'chapters'): Promise<AudioCacheStats> =>
  api.audioCacheStats?.(bookId, chapterIds, toneId, scope) ??
  Promise.resolve({ toneId, total: chapterIds.length, cached: 0, bytes: 0, items: [] });
export const audioCacheClear = (
  bookId: string,
  chapterIds: string[],
  toneId: string,
  keepItemId = '',
  scope: 'chapters' | 'episodes' = 'chapters',
): Promise<AudioCacheClearResult> =>
  api.audioCacheClear
    ? api.audioCacheClear(bookId, chapterIds, toneId, keepItemId, scope)
    : Promise.reject(new Error('当前客户端不支持按书清理听书缓存'));
export const commentEmojis = api.commentEmojis.bind(api);
export const categories = api.categories.bind(api);
export const ranking = api.ranking.bind(api);
export const recommend = api.recommend.bind(api);
export const rankBoards = api.rankBoards.bind(api);
export const rankBoard = api.rankBoard.bind(api);

export const getBookshelf = api.getBookshelf.bind(api);
export const addToBookshelf = api.addToBookshelf.bind(api);
export const removeFromBookshelf = api.removeFromBookshelf.bind(api);
export const updateBookshelfItem = api.updateBookshelfItem.bind(api);

export const replaceBookshelf = api.replaceBookshelf.bind(api);
export const getShelfGroups = api.getShelfGroups.bind(api);
export const saveShelfGroups = api.saveShelfGroups.bind(api);

export const getQrcode = api.getQrcode.bind(api);
export const checkQrcode = api.checkQrcode.bind(api);
export const getUser = api.getUser.bind(api);
export const listAccounts = () => api.listAccounts?.() ?? Promise.resolve([]);
export const switchAccount = (accountId: string) =>
  api.switchAccount?.(accountId) ?? Promise.reject(new Error('当前服务端不支持多账号'));
export const removeAccount = (accountId: string) =>
  api.removeAccount?.(accountId) ?? Promise.reject(new Error('当前服务端不支持多账号'));
export const cancelLogin = () => api.cancelLogin?.() ?? Promise.resolve({ ok: true });
export const logout = api.logout.bind(api);
export const history = api.history.bind(api);
export const getCloudShelf = api.getCloudShelf.bind(api);
export const addToCloudShelf = api.addToCloudShelf.bind(api);
export const removeFromCloudShelf = api.removeFromCloudShelf.bind(api);
export const addVideoToCloudShelf = api.addVideoToCloudShelf.bind(api);
export const removeVideoFromCloudShelf = api.removeVideoFromCloudShelf.bind(api);
export const updateCloudProgress = api.updateCloudProgress.bind(api);
export const updateVideoCloudProgress = api.updateVideoCloudProgress.bind(api);

// 离线下载：老服务端没有这些方法时可选链兜住，界面上也据此隐藏入口
export const canOffline = typeof api.offlineList === 'function';
export const offlineList = () => api.offlineList?.() ?? Promise.resolve([]);
export const dramaEnriching = () => api.offlineDramaEnriching?.() ?? Promise.resolve(false);
export const offlineStatus = (bookId: string) => api.offlineStatus?.(bookId) ?? Promise.resolve(null);
export const offlineDownload = (
  bookId: string,
  title?: string,
  opts?: {
    from?: string;
    to?: string;
    cover?: string;
    comicLayout?: 'all' | 'vertical';
    comicQuality?: import('@/types').ComicQuality;
  },
) =>
  api.offlineDownload
    ? api.offlineDownload(bookId, title, opts)
    : Promise.reject(new Error('当前客户端不支持离线下载'));
/** 这本书哪些章已经在本地了，目录抽屉用它在行尾打勾 */
export const chapterCached = (bookId: string): Promise<string[]> =>
  api.chapterCached ? api.chapterCached(bookId) : Promise.resolve([]);
export const offlineCancel = (bookId: string) =>
  api.offlineCancel ? api.offlineCancel(bookId) : Promise.reject(new Error('当前客户端不支持离线下载'));
export const offlineRemove = (bookId: string) => api.offlineRemove?.(bookId) ?? Promise.resolve();

// 检查更新：老服务端没有这个方法时退化成「已是最新」并给出发布页
export const canCheckUpdate = typeof api.checkUpdate === 'function';
export const checkUpdate = (): Promise<import('@/types').UpdateInfo> =>
  api.checkUpdate?.() ??
  Promise.resolve({
    current: __APP_VERSION__,
    latest: __APP_VERSION__,
    hasUpdate: false,
    url: 'https://github.com/Linmord/fanqie-desktop/releases/latest',
    source: 'local' as const,
  });
export const serverVersion = () => api.appVersion?.() ?? Promise.resolve({ version: '' });

export const getBookmarks = api.getBookmarks.bind(api);
export const saveBookmarks = api.saveBookmarks.bind(api);
export const getSettings = api.getSettings.bind(api);
export const saveSettings = api.saveSettings.bind(api);
export const fontList = api.fontList.bind(api);
export const fontImport = api.fontImport.bind(api);
export const fontData = api.fontData.bind(api);
export const fontRemove = api.fontRemove.bind(api);
export const getAppearance = api.getAppearance.bind(api);
export const setAppearance = api.setAppearance.bind(api);
export const getAppState = api.getAppState.bind(api);
export const saveAppState = api.saveAppState.bind(api);
export const getBackgroundImage = api.getBackgroundImage.bind(api);
export const saveBackgroundImage = api.saveBackgroundImage.bind(api);
export const removeBackgroundImage = api.removeBackgroundImage.bind(api);
export const bossKeyRegistered = api.bossKeyRegistered.bind(api);
export const isFullScreen = api.isFullScreen.bind(api);
export const toggleFullScreen = api.toggleFullScreen.bind(api);
export const setFullScreen = (on: boolean) =>
  api.setFullScreen ? api.setFullScreen(on) : api.toggleFullScreen();
export const onFullScreenChange = api.onFullScreenChange.bind(api);

export const dramaPlay = api.dramaPlay.bind(api);
export const offlineDramaPlay = (seriesId: string, videoId = '', quality = '') =>
  api.offlineDramaPlay
    ? api.offlineDramaPlay(seriesId, videoId, quality)
    : Promise.reject(new Error('当前客户端不支持离线全剧播放'));
export const dramaResolutions = (
  videoId: string,
): Promise<{ resolutions: import('@/types').DramaResolution[]; defaultResolution?: string }> =>
  api.dramaResolutions?.(videoId) ??
  Promise.resolve({ resolutions: [], defaultResolution: '' });
export const dramaRecommendations = (
  seriesId: string,
): Promise<{ items: import('@/types').DramaRecommendation[] }> =>
  api.dramaRecommendations?.(seriesId) ??
  Promise.resolve({ items: [] });
export const dramaLike = (videoId: string, like: boolean): Promise<void> =>
  api.dramaLike?.(videoId, like) ??
  Promise.reject(new Error('当前客户端不支持短剧点赞'));
export const dramaCommentFeed = ((targetId: string, kind: 'series' | 'ep', count = 100, cursor = '') =>
  api.dramaCommentFeed
    ? api.dramaCommentFeed(targetId, kind, count, cursor)
    : Promise.reject(new Error('当前客户端不支持短剧评论'))) as (
  targetId: string,
  kind: 'series' | 'ep',
  count?: number,
  cursor?: string,
) => Promise<unknown>;
export const dramaReplyFeed = ((commentId: string, groupId: string, count = 20, cursor = '') =>
  api.dramaReplyFeed
    ? api.dramaReplyFeed(commentId, groupId, count, cursor)
    : Promise.reject(new Error('当前客户端不支持短剧回复'))) as (
  commentId: string,
  groupId: string,
  count?: number,
  cursor?: string,
) => Promise<unknown>;
export const dramaTimePoint = ((bookId: string, seriesId = '') =>
  api.dramaTimePoint ? api.dramaTimePoint(bookId, seriesId) : Promise.resolve({})) as (
  bookId: string,
  seriesId?: string,
) => Promise<unknown>;
export const dramaProbe = ((seriesId: string) =>
  api.dramaProbe ? api.dramaProbe(seriesId) : Promise.resolve({ playable: false })) as (
  seriesId: string,
) => Promise<unknown>;
export const dramaProbeBatch = ((seriesIds: string[]) =>
  api.dramaProbeBatch ? api.dramaProbeBatch(seriesIds) : Promise.resolve(null)) as (
  seriesIds: string[],
) => Promise<unknown>;
export const dramaSeasons = ((seriesId: string) =>
  api.dramaSeasons
    ? api.dramaSeasons(seriesId)
    : Promise.reject(new Error('当前客户端不支持短剧合集季列表'))) as (
  seriesId: string,
) => Promise<unknown>;
export const dramaEmoticon = ((bookId = '') =>
  api.dramaEmoticon ? api.dramaEmoticon(bookId) : Promise.resolve({ emojis: {} })) as (
  bookId?: string,
) => Promise<{ emojis: Record<string, string> }>;
export const dramaCommentAdd = ((
  targetId: string,
  kind: 'series' | 'ep',
  seriesId: string,
  text: string,
  score = 0,
  watchSeconds = 0,
) =>
  api.dramaCommentAdd
    ? api.dramaCommentAdd(targetId, kind, seriesId, text, score, watchSeconds)
    : Promise.reject(new Error('当前客户端不支持发表短剧评论'))) as (
  targetId: string,
  kind: 'series' | 'ep',
  seriesId: string,
  text: string,
  score?: number,
  watchSeconds?: number,
) => Promise<unknown>;

/** 删除自己的短剧剧评/集评 */
export const dramaCommentDelete = ((commentId: string, serviceId: number) =>
  api.dramaCommentDelete
    ? api.dramaCommentDelete(commentId, serviceId)
    : Promise.reject(new Error('当前客户端不支持删除短剧评论'))) as (
  commentId: string,
  serviceId: number,
) => Promise<unknown>;

/** 发弹幕：offset 取播放器的 currentTime*1000，服务端按毫秒存 */
export const dramaDanmakuAdd = ((
  videoId: string,
  seriesId: string,
  text: string,
  offset = 0,
) =>
  api.dramaDanmakuAdd
    ? api.dramaDanmakuAdd(videoId, seriesId, text, offset)
    : Promise.reject(new Error('当前客户端不支持发送弹幕'))) as (
  videoId: string,
  seriesId: string,
  text: string,
  offset?: number,
) => Promise<unknown>;

/** 回复短剧评论：groupId 是评论所在的组（集评=vid、剧评=series_id），必填且不做回退 */
export const dramaReplyAdd = ((
  groupId: string,
  rootId: string,
  toUserId: string,
  toReplyId: string,
  text: string,
) =>
  api.dramaReplyAdd
    ? api.dramaReplyAdd(groupId, rootId, toUserId, toReplyId, text)
    : Promise.reject(new Error('当前客户端不支持回复短剧评论'))) as (
  groupId: string,
  rootId: string,
  toUserId: string,
  toReplyId: string,
  text: string,
) => Promise<unknown>;
export const dramaCached = (
  videoIds: string[],
  quality = '',
): Promise<{ items: import('@/types').DramaCachedFile[] }> =>
  api.dramaCached?.(videoIds, quality) ?? Promise.resolve({ items: [] });
export const dramaDownload = (
  videoId: string,
  meta?: import('@/types').DramaDownloadMeta,
): Promise<import('@/types').DramaDownloadState> =>
  api.dramaDownload?.(videoId, meta) ??
  Promise.reject(new Error('当前客户端不支持应用内短剧下载'));
export const dramaDownloadStatus = (videoId: string, quality = ''): Promise<import('@/types').DramaDownloadState> =>
  api.dramaDownloadStatus?.(videoId, quality) ??
  Promise.resolve({
    videoId,
    state: 'idle' as const,
    stage: '',
    percent: 0,
    cached: false,
    bytes: 0,
  });
export const dramaDownloadStatuses = (
  videoIds: string[],
  quality = '',
): Promise<import('@/types').DramaDownloadState[]> => {
  if (api.dramaDownloadStatuses) {
    return api.dramaDownloadStatuses(videoIds, quality).then((result) => result.items || []);
  }
  return Promise.all(videoIds.map((videoId) => dramaDownloadStatus(videoId, quality)));
};
export const dramaDownloadCancel = (videoId: string, quality = ''): Promise<import('@/types').DramaDownloadState> =>
  api.dramaDownloadCancel?.(videoId, quality) ??
  Promise.resolve({
    videoId,
    state: 'canceled' as const,
    stage: 'canceled',
    percent: 0,
    cached: false,
    bytes: 0,
  });

// 设置页：应用路径 / 缓存占用 / 清理 / 数据目录迁移 / 外部组件 / 弹幕（旧服务端没有时保持可选）
export const appPaths = () => api.appPaths?.() ?? Promise.reject(new Error('当前客户端不支持应用路径'));
export const cacheStats = () => api.cacheStats?.() ?? Promise.resolve([]);
export const canCacheResources = typeof api.cacheResources === 'function';
export const cacheResources = (kind: string): Promise<import('@/types').CacheResource[]> =>
  api.cacheResources
    ? api.cacheResources(kind)
    : Promise.reject(new Error('当前服务端不支持按资源清理，请更新客户端'));
export const clearCacheEntries = (kind: string, keys: string[]) =>
  api.clearCacheEntries
    ? api.clearCacheEntries(kind, keys)
    : Promise.reject(new Error('当前服务端不支持按资源清理，请更新客户端'));
export const clearCache = (kind: string) =>
  api.clearCache ? api.clearCache(kind) : Promise.reject(new Error('当前客户端不支持清理缓存'));
export const setDataDir = (dir: string) =>
  api.setDataDir ? api.setDataDir(dir) : Promise.reject(new Error('当前客户端不支持迁移数据目录'));
export const canDeviceRegistration = typeof api.deviceRegistration === 'function';
export const deviceRegistration = () =>
  api.deviceRegistration?.() ?? Promise.reject(new Error('当前服务端不支持设备注册管理'));
export const renewDevice = () =>
  api.renewDevice?.() ?? Promise.reject(new Error('当前服务端不支持重新注册设备'));
export const updateDeviceProfile = (profile: import('@/types').DeviceProfileInput) =>
  api.updateDeviceProfile?.(profile) ?? Promise.reject(new Error('当前服务端不支持修改设备参数'));
export const setDeviceIdentity = (deviceId: string, installId: string) =>
  api.setDeviceIdentity?.(deviceId, installId)
  ?? Promise.reject(new Error('当前服务端不支持手动设置设备身份'));
export const dramaDanmaku = (
  videoId: string,
  seriesId: string,
  startOffsetTime = 0,
  durationSeconds = 0,
  cursor = '',
) =>
  api.dramaDanmaku
    ? api.dramaDanmaku(videoId, seriesId, startOffsetTime, durationSeconds, cursor)
    : Promise.resolve({ items: [] });
