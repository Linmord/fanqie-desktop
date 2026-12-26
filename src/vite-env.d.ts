/// <reference types="vite/client" />

/** 后端能力，由 fanqie-server 的 WebSocket 实现（src/services/ws.ts） */
interface NativeAPI {
  search(query: string, page?: number): Promise<import('./types').SearchResult>;
  bookDetail(bookId: string): Promise<import('./types').Book | null>;
  chapters(bookId: string): Promise<import('./types').Chapter[]>;
  chapterContent(itemId: string, force?: boolean, comicQuality?: import('./types').ComicQuality): Promise<import('./types').ChapterContent>;
  commentStats(itemId: string): Promise<Record<string, number>>;
  commentList(itemId: string, bookId: string, paraIndex: number, cursor?: string, sort?: number): Promise<import('./types').CommentPage>;
  commentReplies(commentId: string, cursor?: string): Promise<import('./types').ReplyPage>;
  commentAdd(itemId: string, bookId: string, paraIndex: number, paraText: string, text: string): Promise<import('./types').ParaComment>;
  commentReply(itemId: string, bookId: string, paraIndex: number, paraText: string, rootId: string, toUserId: string, text: string, toReplyId?: string): Promise<import('./types').ParaComment>;
  commentDigg(bookId: string, id: string, like: boolean, isReply: boolean, serviceId: number): Promise<void>;
  commentEmojis(): Promise<Record<string, string>>;
  audioTones(bookId: string): Promise<import('./types').AudioTone[]>;
  /** 听书反查原小说正文：{novelId, audioBookId, fromAudio} */
  audioOrigin?(bookId: string): Promise<{ novelId: string; audioBookId: string; fromAudio: boolean }>;
  audioPlayInfo(itemId: string, toneId: number): Promise<{ url: string; backupUrl: string; proxyUrl?: string; cached?: boolean }>;
  audioTimepoints(bookId: string, itemId: string, toneId: number): Promise<import('./types').AudioTimepoint[]>;
  audioNarration(bookId: string, itemId: string, abookId: string): Promise<import('./types').AudioNarration>;
  narrationCatalog?(abookId: string): Promise<import('./types').NarrationEpisode[]>;
  narrationScript?(abookId: string, itemId: string): Promise<import('./types').NarrationScript>;
  narrationCues?(abookId: string, itemId: string): Promise<import('./types').NarrationCue[]>;
  narrationEpisodeLocation?(abookId: string, itemId: string): Promise<import('./types').NarrationEpisodeLocation>;
  cacheNarrationText?(abookId: string, itemId: string): Promise<import('./types').NarrationTextCacheState>;
  preheatNarrationNext?(abookId: string, itemId: string): Promise<{ queued: number; itemIds: string[] }>;
  /** 按章节逐文件核对听书音频缓存 */
  audioCacheStats?(bookId: string, chapterIds: string[], toneId: string, scope?: 'chapters' | 'episodes'): Promise<import('./services/audioLocal').AudioCacheStats>;
  /** 只清指定书籍/音色的音频文件，正在播放的章节由后端跳过 */
  audioCacheClear?(
    bookId: string,
    chapterIds: string[],
    toneId: string,
    keepItemId?: string,
    scope?: 'chapters' | 'episodes',
  ): Promise<import('./services/audioLocal').AudioCacheClearResult>;
  categories(): Promise<{ id: string; name: string; children: { id: string; name: string }[] }[]>;
  ranking(rankId?: string, page?: number): Promise<import('./types').SearchResult>;
  recommend(): Promise<{ title: string; books: import('./types').Book[] }[]>;
  /** 榜单目录（App 侧排行榜的各个榜） */
  rankBoards(): Promise<import('./types').RankBoardMeta[]>;
  /** 某个榜单的书；limit>0 时随机榜会多拉几轮去重 */
  rankBoard(id: string, limit?: number): Promise<import('./types').RankBoardResult>;
  /** 短剧：拿分集与直连播放地址；videoId 为空时后端挑第一集能看的 */
  dramaPlay(seriesId: string, videoId?: string, quality?: string): Promise<import('./types').DramaPlay>;
  /** 短剧：只取本地已下载分集的离线全剧播放数据（离线/下载区全剧连播用） */
  offlineDramaPlay?(seriesId: string, videoId?: string, quality?: string): Promise<import('./types').DramaPlay>;
  /** 短剧：按需补齐当前集可切换的清晰度列表（离线元数据或 App 多档通道） */
  dramaResolutions?(videoId: string): Promise<{
    resolutions: import('./types').DramaResolution[];
    defaultResolution?: string;
  }>;
  /** 短剧详情页「猜你喜欢」 */
  dramaRecommendations?(seriesId: string): Promise<{
    items: import('./types').DramaRecommendation[];
  }>;
  /** 短剧当前分集点赞/取消点赞 */
  dramaLike?(videoId: string, like: boolean): Promise<void>;
  /** 按文件系统实际结果核对哪些集已下载 */
  dramaCached?(videoIds: string[], quality?: string): Promise<{ items: import('./types').DramaCachedFile[] }>;
  /** 在应用数据目录后台下载一集，立即返回任务状态 */
  dramaDownload?(
    videoId: string,
    meta?: import('./types').DramaDownloadMeta,
  ): Promise<import('./types').DramaDownloadState>;
  /** 查询一集的静默下载状态 */
  dramaDownloadStatus?(videoId: string, quality?: string): Promise<import('./types').DramaDownloadState>;
  /** 批量查询短剧下载状态，避免选集多时每集发一条 WS 请求 */
  dramaDownloadStatuses?(videoIds: string[], quality?: string): Promise<{ items: import('./types').DramaDownloadState[] }>;
  /** 取消排队/进行中的短剧下载 */
  dramaDownloadCancel?(videoId: string, quality?: string): Promise<import('./types').DramaDownloadState>;

  getBookshelf(): Promise<import('./types').BookshelfItem[]>;
  addToBookshelf(item: import('./types').BookshelfItem): Promise<import('./types').BookshelfItem[]>;
  removeFromBookshelf(bookId: string): Promise<import('./types').BookshelfItem[]>;
  updateBookshelfItem(bookId: string, data: Partial<import('./types').BookshelfItem>): Promise<import('./types').BookshelfItem[]>;

  replaceBookshelf(items: import('./types').BookshelfItem[]): Promise<import('./types').BookshelfItem[]>;
  getShelfGroups(): Promise<import('./types').ShelfGroups>;
  saveShelfGroups(groups: import('./types').ShelfGroups): Promise<import('./types').ShelfGroups>;
  getBookmarks(bookId: string): Promise<import('./types').Bookmark[]>;
  saveBookmarks(bookId: string, list: import('./types').Bookmark[]): Promise<import('./types').Bookmark[]>;

  getQrcode(): Promise<{ token: string; image: string; expireTime: number }>;
  checkQrcode(token: string): Promise<import('./types').QrcodeStatus>;
  getUser(): Promise<import('./types').FanqieUser | null>;
  listAccounts?(): Promise<import('./types').AccountInfo[]>;
  switchAccount?(accountId: string): Promise<import('./types').AccountInfo>;
  removeAccount?(accountId: string): Promise<{ ok: boolean }>;
  cancelLogin?(): Promise<{ ok: boolean }>;
  logout(): Promise<void>;
  /** 历史书架：云书架按最近阅读时间倒序（番茄没有独立的历史接口） */
  history(): Promise<import('./types').BookshelfItem[]>;
  getCloudShelf(): Promise<import('./types').BookshelfItem[]>;
  addToCloudShelf(bookId: string): Promise<void>;
  removeFromCloudShelf(bookId: string, bookType?: string): Promise<void>;
  addVideoToCloudShelf(seriesId: string): Promise<void>;
  removeVideoFromCloudShelf(seriesId: string): Promise<void>;
  updateCloudProgress(bookId: string, itemId: string, index: number, progress: number): Promise<void>;
  /** 短剧进度上报：集内位置与累计观看时长都按毫秒传 */
  updateVideoCloudProgress(
    seriesId: string,
    videoId: string,
    index: number,
    positionMs: number,
    cumulativeMs: number,
    totalMs: number,
    episodeCount: number,
  ): Promise<void>;

  /** 离线下载：整本书正文落盘，断网也能读（旧服务端没有时保持可选） */
  offlineList?(): Promise<import('./types').OfflineItem[]>;
  /** 书架短剧分集映射是否仍在后台补全 */
  offlineDramaEnriching?(): Promise<boolean>;
  offlineStatus?(bookId: string): Promise<import('./types').OfflineItem | null>;
  offlineDownload?(
    bookId: string,
    title?: string,
    opts?: { from?: string; to?: string; cover?: string; comicLayout?: 'all' | 'vertical'; comicQuality?: import('./types').ComicQuality },
  ): Promise<import('./types').OfflineItem>;
  /** 这本书哪些章正文已在本地（目录抽屉打勾用） */
  chapterCached?(bookId: string): Promise<string[]>;
  offlineCancel?(bookId: string): Promise<import('./types').OfflineItem>;
  offlineRemove?(bookId: string): Promise<void>;

  /** 查更新：网关去公开仓问最新版本（旧服务端没有时保持可选） */
  checkUpdate?(): Promise<import('./types').UpdateInfo>;
  /** 服务端自身版本号 */
  appVersion?(): Promise<{ version: string; repo?: string; page?: string }>;

  getAppState(): Promise<Record<string, unknown>>;
  saveAppState(state: Record<string, unknown>): Promise<Record<string, unknown>>;
  getBackgroundImage(): Promise<{ data: string }>;
  saveBackgroundImage(dataBase64: string): Promise<{ saved: boolean; bytes?: number }>;
  removeBackgroundImage(): Promise<{ removed: boolean }>;
  getSettings(): Promise<import('./types').ReaderSettings>;
  saveSettings(settings: import('./types').ReaderSettings): Promise<import('./types').ReaderSettings>;
  fontList(): Promise<import('./types').CustomFont[]>;
  /** 导入字体：网关没有系统选择框，前端选好文件后把名字和 base64 字节传上来 */
  fontImport(name: string, dataBase64: string): Promise<import('./types').CustomFont>;
  /** 字体文件的原始字节（base64 编码，由前端解回 ArrayBuffer） */
  fontData(id: string): Promise<{ data: string }>;
  fontRemove(id: string): Promise<import('./types').CustomFont[]>;
  getAppearance(): Promise<import('./types').Appearance>;
  setAppearance(mode: import('./types').Appearance): Promise<import('./types').Appearance>;
  /** 老板键 ⌥+Q 是否注册成功（被其他 App 占用时为 false） */
  bossKeyRegistered(): Promise<boolean>;
  isFullScreen(): Promise<boolean>;
  /** 切换原生/网页全屏，返回切换后实际生效的状态 */
  toggleFullScreen(): Promise<boolean>;
  /** 直接指定全屏状态：桌面壳走系统级全屏，浏览器退回网页全屏；返回实际生效的状态 */
  setFullScreen?(on: boolean): Promise<boolean>;
  /** 返回取消监听的函数 */
  onFullScreenChange(cb: (fullScreen: boolean) => void): () => void;

  /** 应用相关路径（数据目录、各缓存子目录），设置页展示用 */
  appPaths?(): Promise<import('./types').AppPaths>;
  /** 各缓存子目录占用（文件数 + 字节数），设置页展示用 */
  cacheStats?(): Promise<import('./types').CacheStat[]>;
  /** 按书 / 剧集 / 音色列出可单独删除的缓存资源 */
  cacheResources?(kind: string): Promise<import('./types').CacheResource[]>;
  /** 只删除选中的资源 key；空数组不得删除任何内容 */
  clearCacheEntries?(kind: string, keys: string[]): Promise<{ removed: number; bytes: number }>;
  /** 清理某个缓存子目录；kind: chapters/images/offline/audio/drama/fonts */
  clearCache?(kind: string): Promise<{ removed: number; bytes: number }>;
  /** 迁移数据目录到新路径（复制缓存树后切换根目录） */
  setDataDir?(dir: string): Promise<{ moved: number; root: string }>;
  /** 当前设备的注册信息与可选画像预设 */
  deviceRegistration?(): Promise<import('./types').DeviceRegistration>;
  /** 立即重新注册一台当前画像的新设备 */
  renewDevice?(): Promise<import('./types').DeviceRegistration>;
  /** 修改当前设备上报给客户端的画像字段 */
  updateDeviceProfile?(profile: import('./types').DeviceProfileInput): Promise<import('./types').DeviceInfo>;
  /** 手动指定当前设备的 device_id 与 iid */
  setDeviceIdentity?(deviceId: string, installId: string): Promise<import('./types').DeviceInfo>;
  /** 某集的弹幕列表；startOffsetTime 毫秒，durationSeconds 秒 */
  dramaDanmaku?(
    videoId: string,
    seriesId: string,
    startOffsetTime?: number,
    durationSeconds?: number,
    cursor?: string,
  ): Promise<{ items: unknown[]; cursor?: string; hasMore?: boolean }>;
  /** 短剧评论：kind='series' 剧评挂 series_id，kind='ep' 集评挂 vid，单次最多 100 条 */
  dramaCommentFeed?(
    targetId: string,
    kind: 'series' | 'ep',
    count?: number,
    cursor?: string,
  ): Promise<unknown>;
  /** 短剧评论的楼中楼回复 */
  dramaReplyFeed?(
    commentId: string,
    groupId: string,
    count?: number,
    cursor?: string,
  ): Promise<unknown>;
  /** 剧集与原著章节的对应关系 */
  dramaTimePoint?(bookId: string, seriesId?: string): Promise<unknown>;
  /** 轻量探活：这部剧还有没有可播放的分集（下架的剧会返回 playable=false） */
  dramaProbe?(seriesId: string): Promise<unknown>;
  dramaProbeBatch?(seriesIds: string[]): Promise<unknown>;
  /** 合集季列表：返回同一合集下全部有效季（含当前季） */
  dramaSeasons?(seriesId: string): Promise<unknown>;
  /** App 侧表情包 */
  dramaEmoticon?(bookId?: string): Promise<{ emojis: Record<string, string> }>;
  /** 发短剧评论：kind='series' 剧评（score 10 分制）/ 'ep' 集评 */
  dramaCommentAdd?(
    targetId: string,
    kind: 'series' | 'ep',
    seriesId: string,
    text: string,
    score?: number,
    watchSeconds?: number,
  ): Promise<unknown>;
  /** 删除自己的短剧剧评/集评 */
  dramaCommentDelete?(commentId: string, serviceId: number): Promise<unknown>;
  /** 发短剧弹幕：offset 是当前播放位置（毫秒） */
  dramaDanmakuAdd?(
    videoId: string,
    seriesId: string,
    text: string,
    offset?: number,
  ): Promise<unknown>;
  /** 回复短剧评论；groupId 是评论所在的组（集评=vid、剧评=series_id），必填 */
  dramaReplyAdd?(
    groupId: string,
    rootId: string,
    toUserId: string,
    toReplyId: string,
    text: string,
  ): Promise<unknown>;
}

/** package.json 里的版本号，由 vite.config.ts 注入 */
declare const __APP_VERSION__: string;
