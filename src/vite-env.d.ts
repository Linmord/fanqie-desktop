/// <reference types="vite/client" />

/** 后端能力，由 fanqie-server 的 WebSocket 实现（src/services/ws.ts） */
interface NativeAPI {
  search(query: string, page?: number): Promise<import('./types').SearchResult>;
  bookDetail(bookId: string): Promise<import('./types').Book | null>;
  chapters(bookId: string): Promise<import('./types').Chapter[]>;
  chapterContent(itemId: string): Promise<import('./types').ChapterContent>;
  commentStats(itemId: string): Promise<Record<string, number>>;
  commentList(itemId: string, bookId: string, paraIndex: number, cursor?: string, sort?: number): Promise<import('./types').CommentPage>;
  commentReplies(commentId: string, cursor?: string): Promise<import('./types').ReplyPage>;
  commentAdd(itemId: string, bookId: string, paraIndex: number, paraText: string, text: string): Promise<import('./types').ParaComment>;
  commentReply(itemId: string, bookId: string, paraIndex: number, paraText: string, rootId: string, toUserId: string, text: string, toReplyId?: string): Promise<import('./types').ParaComment>;
  commentDigg(bookId: string, id: string, like: boolean, isReply: boolean, serviceId: number): Promise<void>;
  commentEmojis(): Promise<Record<string, string>>;
  audioTones(bookId: string): Promise<import('./types').AudioTone[]>;
  audioPlayInfo(itemId: string, toneId: number): Promise<{ url: string; backupUrl: string }>;
  audioTimepoints(bookId: string, itemId: string, toneId: number): Promise<import('./types').AudioTimepoint[]>;
  audioNarration(bookId: string, itemId: string, abookId: string): Promise<import('./types').AudioNarration>;
  categories(): Promise<{ id: string; name: string; children: { id: string; name: string }[] }[]>;
  ranking(rankId?: string, page?: number): Promise<import('./types').SearchResult>;
  recommend(): Promise<{ title: string; books: import('./types').Book[] }[]>;
  /** 榜单目录（App 侧排行榜的各个榜） */
  rankBoards(): Promise<import('./types').RankBoardMeta[]>;
  /** 某个榜单的书；limit>0 时随机榜会多拉几轮去重 */
  rankBoard(id: string, limit?: number): Promise<import('./types').RankBoardResult>;

  getBookshelf(): Promise<import('./types').BookshelfItem[]>;
  addToBookshelf(item: import('./types').BookshelfItem): Promise<import('./types').BookshelfItem[]>;
  removeFromBookshelf(bookId: string): Promise<import('./types').BookshelfItem[]>;
  updateBookshelfItem(bookId: string, data: Partial<import('./types').BookshelfItem>): Promise<import('./types').BookshelfItem[]>;

  replaceBookshelf(items: import('./types').BookshelfItem[]): Promise<import('./types').BookshelfItem[]>;
  getBookmarks(bookId: string): Promise<import('./types').Bookmark[]>;
  saveBookmarks(bookId: string, list: import('./types').Bookmark[]): Promise<import('./types').Bookmark[]>;

  getQrcode(): Promise<{ token: string; image: string; expireTime: number }>;
  checkQrcode(token: string): Promise<import('./types').QrcodeStatus>;
  getUser(): Promise<import('./types').FanqieUser | null>;
  logout(): Promise<void>;
  /** 历史书架：云书架按最近阅读时间倒序（番茄没有独立的历史接口） */
  history(): Promise<import('./types').BookshelfItem[]>;
  getCloudShelf(): Promise<import('./types').BookshelfItem[]>;
  addToCloudShelf(bookId: string): Promise<void>;
  removeFromCloudShelf(bookId: string): Promise<void>;
  updateCloudProgress(bookId: string, itemId: string, index: number, progress: number): Promise<void>;

  /** 离线下载：整本书正文落盘，断网也能读（旧服务端没有时保持可选） */
  offlineList?(): Promise<import('./types').OfflineItem[]>;
  offlineStatus?(bookId: string): Promise<import('./types').OfflineItem | null>;
  offlineDownload?(
    bookId: string,
    title?: string,
    opts?: { from?: string; to?: string; cover?: string },
  ): Promise<import('./types').OfflineItem>;
  /** 这本书哪些章正文已在本地（目录抽屉打勾用） */
  chapterCached?(bookId: string): Promise<string[]>;
  offlineCancel?(bookId: string): Promise<import('./types').OfflineItem>;
  offlineRemove?(bookId: string): Promise<void>;

  /** 查更新：网关去公开仓问最新版本（旧服务端没有时保持可选） */
  checkUpdate?(): Promise<import('./types').UpdateInfo>;
  /** 服务端自身版本号 */
  appVersion?(): Promise<{ version: string; repo?: string; page?: string }>;

  getSettings(): Promise<import('./types').ReaderSettings>;
  saveSettings(settings: import('./types').ReaderSettings): Promise<import('./types').ReaderSettings>;
  getAppearance(): Promise<import('./types').Appearance>;
  setAppearance(mode: import('./types').Appearance): Promise<import('./types').Appearance>;
  /** 老板键 ⌥+Q 是否注册成功（被其他 App 占用时为 false） */
  bossKeyRegistered(): Promise<boolean>;
  isFullScreen(): Promise<boolean>;
  toggleFullScreen(): Promise<void>;
  /** 打开摸鱼窗口，从这一章的第 para 段接着读，主窗口随之隐藏 */
  openMoyu(bookId: string, chapterId: string, para: number): Promise<void>;
  /** 关闭摸鱼窗口，主窗口回来并收到 onMoyuExit */
  closeMoyu(chapterId: string, para: number): Promise<void>;
  /** 摸鱼窗口：开始拖动（move）或从右下角缩放（resize） */
  startMoyuDrag(mode: 'move' | 'resize'): Promise<void>;
  getMoyuPrefs(): Promise<import('./types').MoyuPrefs>;
  saveMoyuPrefs(patch: Partial<import('./types').MoyuPrefs>): Promise<import('./types').MoyuPrefs>;
  /** 返回取消监听的函数 */
  onMoyuExit(cb: (pos: { chapterId: string; para: number }) => void): () => void;
  /** 返回取消监听的函数 */
  onFullScreenChange(cb: (fullScreen: boolean) => void): () => void;
}

/** package.json 里的版本号，由 vite.config.ts 注入 */
declare const __APP_VERSION__: string;
