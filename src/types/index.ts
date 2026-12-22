/** 书籍信息 */
export interface Book {
  id: string;
  title: string;
  author: string;
  cover: string;
  description: string;
  category: string;
  wordCount: number;
  status: '连载中' | '已完结';
  latestChapter: string;
  /** APP 榜单里带的人在读数，网页接口没有这个字段 */
  readCount?: number;
  /** APP 榜单里带的热度文案（如「2529.4万热度」），听书榜用 */
  rankScore?: string;
  /** APP 榜单里带的阅读/收听人气文案（如「6027人在听」） */
  readCntText?: string;
  /** APP 榜单里带的书架收藏数 */
  shelfCount?: number;
  /** 是不是漫画书（后端按 comic_book_type / img_number / 每章字数判的） */
  comic?: boolean;
  /** 后端复核预算外的漫画候选（genre=1），前端先按「漫」展示 */
  comicCandidate?: boolean;
  /** 漫画排版能力：all=三种模式都能用，vertical=只能上下滚；缺省按图片比例判 */
  comicLayout?: 'all' | 'vertical';
  /** 是有声书（搜索与详情接口的 book_type=1） */
  audio?: boolean;
  /** 正文版合并进来的有声版 id；音色列表与主播章节映射要用它 */
  audioBookId?: string;
  /** 有声版对应的原小说 id（榜单里带的 related_novel_bookid），点开听书时直接进正文用 */
  novelId?: string;
  /** 上游书目类型；有声书为 "1" */
  bookType?: string;
  /** 这个是短剧不是书（首页「短剧」tab 里的卡片，点开走 /drama/:seriesId） */
  drama?: boolean;
  /** 短剧的剧集 id，播放页与分集接口都按它取 */
  seriesId?: string;
  /** 短剧首集的视频 id，留着方便直接起播 */
  vid?: string;
  /** 短剧总集数 */
  episodeCount?: number;
  /** 短剧评分（App 里显示的 8.2 这种字符串） */
  score?: string;
  /** 竖屏短剧 */
  vertical?: boolean;
}

/** 章节信息 */
export interface Chapter {
  id: string;
  title: string;
  bookId: string;
  index: number;
  content?: string;
  isVip: boolean;
}

/** 搜索结果 */
export interface SearchResult {
  books: Book[];
  total: number;
  hasMore: boolean;
}

/** 榜单目录项（列表页 tab 用，不含书） */
export interface RankBoardMeta {
  id: string;
  name: string;
  desc: string;
  /** 分组名，目前后端只有 main 一组，留字段方便以后加男女频分区 */
  group: string;
}

/** 一个榜单的书 */
export interface RankBoardResult {
  id: string;
  name: string;
  desc: string;
  books: Book[];
  total: number;
  hasMore: boolean;
}

/** 短剧的一集 */
export interface DramaEpisode {
  /** 第几集，从 1 开始 */
  index: number;
  videoId: string;
  /** 这一集的文案，App 里放的其实是剧情简介，不是「第几集」 */
  title: string;
  /** 时长，秒 */
  duration: number;
  /** 要解锁才能看（付费集） */
  needUnlock: boolean;
  cover: string;
  /** 本集点赞数 */
  diggedCount?: number;
  /** 当前账号是否已点赞本集 */
  liked?: boolean;
}

/** 短剧详情 + 播放地址 */
export interface DramaPlay {
  seriesId: string;
  title: string;
  intro: string;
  cover: string;
  status: '连载中' | '已完结' | '离线缓存';
  /** 后端离线回放重建的数据（无网络时只含已缓存分集） */
  offline?: boolean;
  /** 总集数 */
  episodeCount: number;
  playCount: number;
  followCount: number;
  /** App 里的分集说明，如「共 251 集」 */
  rightText: string;
  episodes: DramaEpisode[];
  /** 当前拿到的这一集，从 1 开始 */
  index: number;
  videoId: string;
  /** 直连 mp4，播放时不用再带 Referer 或 Cookie */
  playUrl: string;
  backupUrl: string;
  /** 播放地址过期时间，秒级时间戳，大约 6 小时 */
  expireAt: number;
  width: number;
  height: number;
  /** 这部剧对应的原著书 id（详情接口的 related_novel_book_id），没改编就没这个字段 */
  relatedNovelBookId?: string;
  /** 详情里带回的书目摘要，同样只在有原著时下发 */
  book?: Book;
  /** 片源提供的全部清晰度；旧网关没有这个字段 */
  resolutions?: DramaResolution[];
  /** 「自动」默认选的档位 */
  defaultResolution?: string;
  /** 真人剧 / 漫剧等 */
  dramaType?: string;
  /** 真人剧演职人员（AI 剧为空） */
  celebrities?: DramaCelebrity[];
}

export interface DramaCelebrity {
  /** 演员姓名 */
  name: string;
  /** 饰演角色 */
  role: string;
  /** 演员照片 */
  avatar: string;
  id?: string;
}

export interface DramaRecommendation {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  recText?: string;
  score?: number;
  playCount?: number;
  vertical?: boolean;
  contentType?: number;
}

export interface DramaResolution {
  label: string;
  width: number;
  height: number;
  bitrate: number;
  codec: string;
  /** 是否为后端默认档 */
  default: boolean;
  /** 网关播放地址（带 q=清晰度） */
  url: string;
}

/** 剧↔原著映射的一条：某一集的哪一段时间落在原著第几章第几段 */
export interface DramaTimePointEntry {
  /** 原著章节 id */
  itemId: string;
  /** 该段在章节里的原始行号 */
  startPara: number;
  startTime: number;
  endTime: number;
}

/** dramaTimePoint(bookId) 归一化后的结果 */
export interface DramaTimePointMap {
  /** 服务端是否给全了映射；匿名请求实测为 false，只有 match_video_id 可用 */
  hasTtvInfo: boolean;
  /** 主要改编剧的 series_id */
  matchVideoId: string;
  /** NovelToVideoMap 里真正绑定章节的 series_id，按首次出现顺序去重 */
  seriesIds: string[];
  /** {series_id: cover} */
  videoCover: Record<string, string>;
  /** {video_id: [{item_id, start_para, start_time, end_time}]} */
  videoToNovel: Record<string, DramaTimePointEntry[]>;
  /** {item_id: [video_id]} */
  novelToVideo: Record<string, string[]>;
}

/** 已在应用数据目录中的短剧文件 */
export interface DramaCachedFile {
  videoId: string;
  cached: boolean;
  bytes: number;
}

/** 网关静默下载任务的当前状态 */
export interface DramaDownloadState {
  videoId: string;
  quality?: string;
  actualQuality?: string;
  state: 'idle' | 'queued' | 'downloading' | 'waiting_transcode' | 'transcoding' | 'done' | 'canceled' | 'error';
  stage: string;
  percent: number;
  cached: boolean;
  bytes: number;
  totalBytes?: number;
  downloadedBytes?: number;
  speedBps?: number;
  etaSec?: number;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
  error?: string;
}

/** 下载短剧某一集时顺手记下它属于哪部剧，离线列表和书架角标靠它聚合 */
export interface DramaDownloadMeta {
  seriesId: string;
  title: string;
  cover: string;
  episodeCount: number;
  index: number;
  quality?: string;
}

/** 书架条目 */
export interface BookshelfItem {
  book: Book;
  lastReadChapterId: string;
  lastReadChapterTitle: string;
  /** 读到的章在目录里的序号（从 0 数）；云端来自 real_chapter_order - 1 */
  lastReadIndex?: number;
  /** 全书章节 / 分集数；登录时取自云书架，本地阅读时也会记下 */
  chapterCount?: number;
  /** 最新一章的更新时间，只有云书架会给 */
  lastChapterAt?: string;
  /** 章内读到第几段（按正文行序号），只存本地，不同步云端 */
  lastReadParaIndex?: number;
  progress: number;
  addedAt: string;
  updatedAt: string;
  /** 短剧历史额外字段：第几集、集内进度与累计观看时长（毫秒） */
  readAt?: string;
  videoIndex?: number;
  videoPositionMs?: number;
  videoDurationMs?: number;
  videoCumulativeMs?: number;
}

/** 全应用外观模式 */
export type Appearance = 'system' | 'light' | 'dark';

/** 阅读器主题：auto 跟随应用明暗，其余为固定主题，颜色定义在 index.css */
export type ReaderThemeId = 'auto' | 'ivory' | 'paper' | 'sepia' | 'green' | 'mist' | 'night' | 'ink';

/** 阅读器正文字体：内置三种，或导入的字体 custom:<id> */
export type ReaderFontId = 'serif' | 'sans' | 'kai' | `custom:${string}`;

/** 用户导入的字体 */
export interface CustomFont {
  id: string;
  name: string;
}

/** 阅读模式 */
export type ReadingMode = 'scroll' | 'page';

/** 漫画翻页方式：上下滚 / 日漫（左滑下一页）/ 普通（右滑下一页） */
export type ComicMode = 'vertical' | 'manga' | 'normal';

/** 漫画画质：App 接口里的 picInfos（原画）/ lowPicInfos（流畅 480p）。 */
export type ComicQuality = 'high' | 'low';

/**
 * 左右排版时一屏固定看几张（视野宽度），以及一次翻页走多远。
 *
 * natural 自然：跟手一张一张走，每格宽度 = 图片实际宽度；
 * double 双页：视野固定两页，一翻正好跳过两页；
 * triple 三页：视野固定三页，一翻正好跳过三页。
 */
export type ComicViewMode = 'natural' | 'double' | 'triple';

/** 阅读器设置 */
/** 书架分组：只存本地，books 记每本书所在的分组，不在里面的算未分组 */
export interface ShelfGroups {
  groups: { id: string; name: string }[];
  books: Record<string, string>;
}

/** 书签：记到某章某一段（原始行号），只存本地 */
/** 检查更新的结果 */
export interface UpdateInfo {
  current: string;
  latest: string;
  hasUpdate: boolean;
  /** 发布页地址 */
  url: string;
  notes?: string;
  /** 数据来自哪：version.json / github-api */
  source?: string;
}

export interface Bookmark {
  chapterId: string;
  chapterTitle: string;
  para: number;
  /** 段首摘录 */
  excerpt: string;
  createdAt: number;
}

export interface ReaderSettings {
  fontSize: number;
  lineHeight: number;
  pageWidth: number;
  theme: ReaderThemeId;
  fontFamily: ReaderFontId;
  readingMode: ReadingMode;
  /** 段间距，单位 em */
  paraSpacing: number;
  /** 段首空两字 */
  indent: boolean;
  /** 小说正文缩放倍率，0.1–2，1 为原始大小 */
  readerZoom: number;
  /** 漫画缩放倍率，与小说正文分开保存，0.1–2，1 为原始大小 */
  comicZoom: number;
  /** 听书时正文是否跟随高亮 */
  followAudio: boolean;
  /** 自动跟随开关；兼容旧存档，开启跟随时恒为 true（只剩自动 / 不跟随） */
  followAudioAuto: boolean;
  /** 漫画翻页方式，和文字阅读的 readingMode 分开存 */
  comicMode: ComicMode;
  /** 漫画画面宽度，0 表示铺满窗口 */
  comicWidth: number;
  /** 自动阅读每步停留毫秒数 */
  autoReadMs: number;
  /** 漫画左右模式在轨道上往两侧各预备几张（最少 1，30 张≈往后两话） */
  comicPreload: number;
  /** 左右排版的视野：自然 / 双页 / 三页 */
  comicView: ComicViewMode;
  /** 漫画阅读画质：原画或流畅 480p */
  comicQuality: ComicQuality;
}

/** 番茄账号 */
export interface FanqieUser {
  id: string;
  name: string;
  avatar: string;
  isVip: boolean;
}

/** 扫码状态 */
export interface QrcodeStatus {
  status: 'new' | 'scanned' | 'expired' | 'success' | 'error';
  user?: FanqieUser | null;
  message?: string;
  deviceWarning?: string;
}

/** 漫画的一格图 */
export interface ComicImage {
  md5: string;
  originalMd5?: string;
  url: string;
  originUrl?: string;
  quality?: ComicQuality | string;
  width: number;
  height: number;
  /** 已经下到本地，改用 /offline-img/<md5> 读，断网也能看 */
  local?: boolean;
  /** 走网关的统一取图地址（后端负责回源 + 解密），番茄自有漫画必须用这个 */
  gateway?: string;
  /** 这一页是密文（番茄自有漫画），直连 CDN 只会拿到乱码，必须走网关 */
  encrypted?: boolean;
  /** 后端判断这页能不能取回来；false 说明还缺章级密钥，要重新打开本话 */
  ready?: boolean;
}

/** 章节正文；paraIdx 与 content 按行一一对应，是段评用的段落序号 */
export interface ChapterContent {
  content: string;
  fontCss: string;
  paraIdx?: number[];
  /** 漫画章只有图没有正文 */
  images?: ComicImage[];
  comic?: boolean;
}

/** 听书音色：AI 朗读的 key 是音色 id，真人主播的 key 是 abook:有声书 id */
export interface AudioTone {
  key: string;
  kind: 'tts' | 'narrator';
  title: string;
  /** 官方的一句话介绍，如"自然流畅" */
  description: string;
}

/** 听书时间轴里的一句：para 是段评同款段落 idx，10000 表示标题；时间为毫秒 */
export interface AudioTimepoint {
  start: number;
  end: number;
  para: number;
  /** 主播一章跨多集时，该时间点属于哪一段 */
  segment?: number;
  audioItemId?: string;
}

/** 真人主播有声书自己的分集 */
export interface NarrationEpisode {
  id: string;
  title: string;
  index: number;
}

/** 一集有声内容在某毫秒起点对应的小说章节 */
export interface NarrationEpisodeChapterMark {
  startMs: number;
  chapterId: string;
  chapterTitle: string;
  para: number;
}

export interface NarrationEpisodeLocation {
  marks: NarrationEpisodeChapterMark[];
}

/** 主播口播稿段落；index 是稿内顺序，idx 是 XHTML 原始段落号 */
export interface NarrationParagraph {
  index: number;
  idx: number;
  text: string;
}

/** 口播稿字幕窗口：段落与起止毫秒；字符偏移已停用 */
export interface NarrationCue {
  para: number;
  startOffset?: number;
  endPara: number;
  endOffset?: number;
  start: number;
  end: number;
}

export interface NarrationScript {
  abookId: string;
  itemId: string;
  paragraphs: NarrationParagraph[];
  cached?: boolean;
}

export interface NarrationTextCacheState {
  abookId: string;
  itemId: string;
  script: boolean;
  cues: boolean;
  pending?: boolean;
}

export interface AudioNarrationSegment {
  itemId: string;
  title?: string;
  index?: number;
  /** 该集内本章内容的起点/终点（毫秒）；缺省 0 表示整集 */
  startMs?: number;
  endMs?: number;
  url: string;
  backupUrl: string;
  proxyUrl?: string;
  duration?: number;
  points: AudioTimepoint[];
}

/** 真人主播一章的音频，及每段在音频里的时间 */
export interface AudioNarration {
  url: string;
  backupUrl: string;
  /** 真人音轨走本地 /audio/ 代理时返回的地址 */
  proxyUrl?: string;
  /** 有声书里实际对应的一章；离线缓存按它和 tone=0 落盘 */
  audioItemId?: string;
  points: AudioTimepoint[];
  /** 一章跨多集时的完整播放列表 */
  segments?: AudioNarrationSegment[];
  allPoints?: AudioTimepoint[];
  sync?: 'para' | 'legacy' | 'title' | 'content';
}

/** 段评或回复 */
export interface ParaComment {
  id: string;
  isReply: boolean;
  userId: string;
  serviceId: number;
  /** 当前登录账号是否赞过 */
  liked: boolean;
  text: string;
  /** 评论配图：thumb 是缩略图，url 是原图；sticker 为 App 表情包/贴纸（展示尺寸更小） */
  images: { thumb: string; url: string; width: number; height: number; sticker?: boolean }[];
  time: number;
  userName: string;
  avatar: string;
  isAuthor: boolean;
  /** 仅当前这本书的作者（平台结构化字段确认）；普通平台作家为 false */
  isBookAuthor?: boolean;
  /** 平台认证作家/作者称号，不等于当前书作者 */
  isPlatformWriter?: boolean;
  /** 评论所属书籍 id（上游 expand.book_id） */
  bookId?: string;
  /** 上游 expand.creator_id；非 0 时用于精确比对本书作者 userId */
  creatorId?: string;
  isVip: boolean;
  isWriter?: boolean;
  vipLevel?: 'vip' | 'svip';
  titles: string[];
  /** 上游 user_title_info 铺平后的称号（活动徽章，可多个） */
  titleBadges?: CommentTitleBadge[];
  /** 佩戴中的 SVIP 贴纸 */
  sticker?: CommentSticker | null;
  /** 粉丝榜名次（1-100 才显示） */
  fanRankNum?: number;
  /** 作者自定义的粉丝榜称号 */
  fanRankTitle?: string;
  /** 楼主（评论主人） */
  isOwner?: boolean;
  /** 蓝 V 认证 */
  blueVip?: boolean;
  /** 官方认证 */
  officialCert?: boolean;
  /** CP 标识 */
  cp?: boolean;
  /** 作者回复过这条评论 */
  authorReplied?: boolean;
  /** 置顶评论 */
  pinned?: boolean;
  diggCount: number;
  replyCount: number;
  authorLiked: boolean;
  replyTo: string;
  /** 剧评评分，10 分制；段评与集评没有这个字段 */
  score?: number;
  /** 评分后缀文案，如「推荐」 */
  scoreSuffix?: string;
  /** 上游是否允许当前用户删除这条评论 */
  canDelete?: boolean;
}

export interface CommentTitleBadge {
  text: string;
  enTitle?: string;
  icon?: string;
  iconWidth?: number;
  iconHeight?: number;
  bgColor?: string;
  color?: string;
  isAuthor?: boolean;
  isVip?: boolean;
  vipLevel?: 'vip' | 'svip';
}

export interface CommentSticker {
  name: string;
  bgColor?: string;
  url?: string;
  smallUrl?: string;
  id?: number;
}

export interface CommentPage {
  comments: ParaComment[];
  cursor: string;
  hasMore: boolean;
  total: number;
}

export interface ReplyPage {
  replies: ParaComment[];
  cursor: string;
  hasMore: boolean;
}

/** 一本书的离线下载状态：state 为 downloading / done / canceled / error */
export interface OfflineItem {
  bookId: string;
  title: string;
  /** 全书章节数 */
  total: number;
  /** 已落盘的章节数 */
  done: number;
  /** 取不到正文的章节数（多半未购买） */
  failed: number;
  /** 0~100，后端算好的百分比 */
  percent: number;
  state: 'downloading' | 'done' | 'canceled' | 'error';
  error?: string;
  /** 失败章节的条数 */
  missing: number;
  startedAt: number;
  updatedAt: number;
  /** 漫画书，卡片上挂「漫」角标 */
  comic?: boolean;
  /** 漫画排版能力，离线书架恢复横/竖标识 */
  comicLayout?: 'all' | 'vertical';
  /** 漫画下载画质：high=原画，low=流畅 480p */
  comicQuality?: ComicQuality | string;
  /** 漫画图总数 / 已下到本地的张数 */
  images?: number;
  imagesDone?: number;
  /** 只有阅读时落盘的本地缓存，没有显式离线下载任务 */
  cachedOnly?: boolean;
  /** 整本书的章节数（download 的 total 是本次范围内的章数） */
  chapters?: number;
  /** 本地已有正文的章数，用来显示「已缓存 12 / 540 章」 */
  cached?: number;
  /** 封面地址，离线页拿它显示真封面 */
  cover?: string;
  /** 短剧离线条目：bookId/seriesId 都是剧集 id */
  drama?: boolean;
  seriesId?: string;
  /** 全剧集数 */
  episodes?: number;
  /** 已落盘文件占用字节数 */
  bytes?: number;
}

/** 应用相关路径（数据目录、各缓存子目录） */
export interface AppPaths {
  root: string;
  data: string;
  chapters: string;
  images: string;
  offline: string;
  audio: string;
  drama: string;
  fonts: string;
  log: string;
  configFile: string;
}

/** 一个缓存子目录的占用情况 */
export interface CacheStat {
  name: string;
  dir: string;
  files: number;
  bytes: number;
}

/** 可单独清理的一项资源：通常是一本书、一部剧或一个音色 */
export interface CacheResource {
  key: string;
  kind: string;
  bookId: string;
  title: string;
  detail?: string;
  files: number;
  bytes: number;
  dir: string;
  offline?: boolean;
  deletable?: boolean;
}

export interface DeviceInfo {
  device_id: string;
  install_id: string;
  device_type: string;
  device_brand: string;
  cdid: string;
  openudid: string;
  os_version?: string;
  os_api?: number;
  build_id?: string;
  resolution?: string;
  dpi?: string;
  language?: string;
  cpu_abi?: string;
  /** 被判定失效后暂停使用的时间（Unix 秒）；空/0 表示正常 */
  paused_at?: number;
  paused_reason?: string;
  v5_used?: number;
  v5_total?: number;
  v5_paused_until?: number;
  v5_paused_reason?: string;
  v5_disabled_at?: number;
  v5_last_success_at?: number;
  v5_last_empty_at?: number;
  v5_empty_streak?: number;
  registered_at?: number;
  manual_identity?: boolean;
  replaced_at?: number;
  previous_device_id?: string;
  replace_reason?: string;
}

export interface DeviceProfile {
  id: string;
  name: string;
  brand: string;
  model: string;
  osVersion: string;
  osApi: number;
  buildId: string;
  resolution: string;
  dpi: string;
  language: string;
  cpuAbi: string;
}

export interface DeviceProfileInput {
  brand: string;
  model: string;
  osVersion: string;
  osApi: number;
  buildId: string;
  resolution: string;
  dpi: string;
  language: string;
  cpuAbi: string;
}

export interface DeviceRegistration {
  device: DeviceInfo;
  profiles: DeviceProfile[];
  appVersion?: string;
  appVersionCode?: number;
}

export interface AccountInfo {
  id: string;
  name: string;
  avatar: string;
  isVip: boolean;
  deviceId: string;
  deviceIds?: string[];
  current: boolean;
  deviceWarning?: string;
}
