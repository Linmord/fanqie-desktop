import { create } from 'zustand';
import type {
  AudioNarration, AudioNarrationSegment, AudioTimepoint, AudioTone, Book, Chapter,
  NarrationCue, NarrationEpisode, NarrationEpisodeChapterMark, NarrationParagraph,
} from '@/types';
import * as api from '@/services/api';
import { patchAppState, readAppState } from '@/services/appState';
import { peekCatalog } from '@/services/catalog';
import { readLocalAudioHistory, rememberAudioListen } from '@/services/audioLocal';
import { useReader } from '@/stores/reader';
import { usePlayerVolume } from '@/stores/playerVolume';
import { useSidebarTabs } from '@/stores/tabs';
import { activeNarrationCue, cueParagraph } from '@/stores/narrationCueSync';
import { splitParagraphs } from '@/components/Reader/text';
import { humanizeError, toastInfo, toastOk } from '@/utils/toast';

export const TITLE_PARA = 10000;
export const AUDIO_RATES = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const TONE_KEY = 'fq-audio-tone';
const RATE_KEY = 'fq-audio-rate';

/** 当前书的朗读能力：narrator=真人主播，ai=只有 AI 音色，mixed=两者都有 */
export type AudioBookMode = 'unknown' | 'narrator' | 'ai' | 'mixed';

export const audioModeOfTones = (tones: AudioTone[]): AudioBookMode => {
  const hasNarrator = tones.some((t) => t.kind === 'narrator');
  const hasTts = tones.some((t) => t.kind === 'tts');
  if (hasNarrator && hasTts) return 'mixed';
  if (hasNarrator) return 'narrator';
  if (hasTts) return 'ai';
  return 'unknown';
};

const narrationMarkAt = (marks: NarrationEpisodeChapterMark[], ms: number) => {
  let active: NarrationEpisodeChapterMark | undefined;
  for (const mark of marks) {
    if (mark.startMs <= ms) active = mark;
    else break;
  }
  return active || marks[0];
};

const isMissingNarrationError = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e ?? '');
  return /(未录制|没录到|无对齐|没有可用分段|没有音频地址|暂时没有音频|与正文不一致或缺失)/.test(message);
};

const loadStr = (key: string) => {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
};
const load = (key: string) => Number(loadStr(key)) || 0;
const keep = (key: string, v: number | string) => {
  try { localStorage.setItem(key, String(v)); } catch { /* 存不了就算了 */ }
};
const toneBookKey = (bookId: string) => `${TONE_KEY}:${bookId}`;

// 桌面端每次启动用随机端口，localStorage 按 origin 隔离、重启就丢；
// 音色记忆必须进 app-state（app-state.json，和音量等偏好一样跨启动）。
const TONE_PREFS_KEY = 'audioToneByBook';

function readTonePrefs(): Record<string, string> {
  const raw = readAppState()[TONE_PREFS_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v) out[k] = v;
  }
  return out;
}

/** 音色按书保存，避免一本真人书的主播 id 串到另一本书。 */
export const savedToneForBook = (bookId: string) => {
  if (!bookId) return '';
  return readTonePrefs()[bookId] || loadStr(toneBookKey(bookId));
};

function rememberToneForBook(bookId: string, key: string) {
  if (!bookId || !key) return;
  keep(toneBookKey(bookId), key);
  const prefs = readTonePrefs();
  if (prefs[bookId] === key) return;
  prefs[bookId] = key;
  void patchAppState({ [TONE_PREFS_KEY]: prefs });
}

const LEGACY_NARRATION_SYNC_KEYS = [
  'narrationSyncByCue',
  'narrationSyncByTone',
  'narrationSyncByEpisode',
] as const;

/** 手动对时已移除；只清一次旧键，避免升级后旧偏移继续污染。 */
export function dropLegacyNarrationSyncState() {
  const state = readAppState();
  if (!LEGACY_NARRATION_SYNC_KEYS.some((key) => key in state)) return;
  const patch: Record<string, undefined> = {};
  for (const key of LEGACY_NARRATION_SYNC_KEYS) patch[key] = undefined;
  void patchAppState(patch);
}

type OfflineToneCandidate = {
  key: string;
  kind: 'narrator' | 'tts';
  abookId: string;
};

const playableAudioInfo = (info: {
  url?: string;
  proxyUrl?: string;
  cached?: boolean;
}): boolean => Boolean(info.cached || info.proxyUrl || info.url);

/** 断网时音色列表拉不到，只能验证真正属于本书的本地音色。不能因为书有
 * audioBookId 就擅自选主播，否则只缓存了 AI 音色的书会起播失败；主播也要
 * 验证对应音频或章映射确实可播，不能仅凭保存过的 key 猜。 */
const offlineToneProbe = async (
  bookId: string,
  itemId: string,
  abookId: string,
  preferredTone = '',
): Promise<AudioTone[]> => {
  const record = readLocalAudioHistory().find((it) => it.book.id === bookId);
  const candidates: OfflineToneCandidate[] = [];
  const add = (raw: string) => {
    const key = raw.trim();
    if (!key) return;
    if (key.startsWith('abook:')) {
      const id = key.slice(6).trim();
      if (!id || id === '0' || candidates.some((it) => it.key === key)) return;
      candidates.push({ key: `abook:${id}`, kind: 'narrator', abookId: id });
      return;
    }
    if (!/^\d+$/.test(key) || candidates.some((it) => it.key === key)) return;
    candidates.push({ key, kind: 'tts', abookId: '' });
  };

  add(preferredTone);
  add(savedToneForBook(bookId));
  add(record?.toneKey || '');
  for (const key of Object.keys(record?.chapterCache || {})) add(key);
  for (const key of Object.keys(record?.episodeCache || {})) add(`abook:${key}`);
  add(record?.abookId ? `abook:${record.abookId}` : '');
  add(abookId ? `abook:${abookId}` : '');
  add(DEFAULT_OFFLINE_TTS_TONE);

  for (const candidate of candidates) {
    try {
      if (candidate.kind === 'tts') {
        const info = await api.audioPlayInfo(itemId, Number(candidate.key)) as {
          url?: string; proxyUrl?: string; cached?: boolean;
        };
        if (playableAudioInfo(info)) {
          return [{ key: candidate.key, kind: 'tts', title: '已缓存音色', description: '' }];
        }
        continue;
      }
      // 直接选集时 itemId 就是有声集；从正文进入时则是小说章，需要验证章映射。
      const direct = await api.audioPlayInfo(itemId, 0) as {
        url?: string; proxyUrl?: string; cached?: boolean;
      };
      if (playableAudioInfo(direct)) {
        return [{ key: candidate.key, kind: 'narrator', title: '已缓存主播', description: '' }];
      }
      const narration = await api.audioNarration(bookId, itemId, candidate.abookId);
      if (playableAudioInfo(narration) || narration.segments?.some((seg) => !!(seg.proxyUrl || seg.url))) {
        return [{ key: candidate.key, kind: 'narrator', title: '已缓存主播', description: '' }];
      }
    } catch { /* 这个候选没有可用的本地缓存，继续试下一个 */ }
  }
  return [];
};

/** 断网兜底 AI 音色：优先上次保存的，没有就用实测各书通用的音色 1。 */
const DEFAULT_OFFLINE_TTS_TONE = '1';

type PrepProgress = { stage: string; percent: number };

interface StartArgs {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  para: number;
  toneKey?: string;
  episodeId?: string;
  /** 调用方已拿到的音色列表（AudioNarrationPage 能力判断后复用，少打一次接口） */
  tones?: AudioTone[];
  /** 听书入口自动起播：拿到真人主播音色后立刻通知阅读页弹口播稿，不等音频加载完 */
  autoNarration?: boolean;
  /** 从听书记录恢复时跳到的秒数 */
  resumeSec?: number;
  /** 正文双击起播：选定 AI 音色后立即高亮目标段，真人主播不生效。 */
  manualHighlight?: boolean;
}

interface NarrationSelection {
  itemId: string;
  index: number;
}

interface AudioState {
  /** 听书条是否开着；离开正文页也不关，音频在后台继续 */
  open: boolean;
  bookId: string;
  /** 正文版对应的有声版 id；没有时为空中，主播音色与章节映射用它 */
  audioBookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  /** 当前朗读到的段评 idx（10000 = 章节标题） */
  para: number;
  /** 当前朗读段的正文预览 */
  currentText: string;
  /** 预览区三段：上一段 / 当前段 / 下一段 */
  currentTexts: string[];
  /** 开始时的目录快照：离开正文页后还能继续上一章/下一章 */
  chapters: Chapter[];
  tones: AudioTone[];
  /** 从 tones 推出的朗读能力；AI 书不入口播稿/主播分集流程 */
  bookMode: AudioBookMode;
  toneKey: string;
  /** 真人主播有声书自己的分集，与小说 chapters 分开 */
  narrationEpisodes: NarrationEpisode[];
  narrationItemId: string;
  narrationIndex: number;
  /** 当前有声集覆盖的小说章节边界；按播放毫秒切换 chapterId */
  narrationChapterMarks: NarrationEpisodeChapterMark[];
  narrationDirect: boolean;
  narrationScript: NarrationParagraph[];
  narrationCues: NarrationCue[];
  narrationScriptPara: number;
  narrationManualPara: number;
  narrationTextLoading: boolean;
  narrationTextError: string;
  narrationTextPending: boolean;
  /** 自动回退前的主播 key；菜单里据此显示「重试主播」 */
  fallbackFrom: string;
  rate: number;
  playing: boolean;
  loading: boolean;
  time: { cur: number; total: number };
  error: string;
  prep: PrepProgress | null;
  /** 定时关闭：null=未设定；{ mode:'chapters', n } 按章节数关闭；{ mode:'minutes', m } 按分钟数关闭 */
  sleepTimer: { mode: 'chapters' | 'minutes'; n: number } | null;

  start: (args: StartArgs) => Promise<void>;
  close: () => void;
  toggle: () => void;
  step: (delta: number) => boolean;
  playEpisode: (itemId: string) => Promise<void>;
  loadNarrationCatalog: () => Promise<void>;
  seekNarrationPara: (para: number) => void;
  retryNarrationText: () => void;
  changeTone: (key: string) => void;
  changeRate: (v: number) => void;
  /** 从正文某段开始/跳转；chapterId 不同就换章 */
  seekPara: (chapterId: string, para: number) => void;
  /** 按播放时间（秒）跳进度；时间轴未就绪时回退到当前段落 */
  seek: (sec: number) => void;
  /** 直接继续播放，不清定时关闭等状态 */
  resume: () => void;
  /** 设定定时关闭；传 null 取消 */
  setSleepTimer: (t: { mode: 'chapters' | 'minutes'; n: number } | null) => void;
  /** 暂停播放（定时关闭等场景用，不切换播放态） */
  pause: () => void;
  /** 节流保存当前听书集数与播放秒数 */
  saveHistory: (force?: boolean) => void;
}

/** 全局唯一的 audio 元素：Reader 卸载了也不销毁 */
const el = new Audio();
{
  const initialVolume = usePlayerVolume.getState();
  el.volume = initialVolume.volume;
  el.muted = initialVolume.muted;
  usePlayerVolume.subscribe((state, previous) => {
    if (el.muted !== state.muted || previous.muted !== state.muted) el.muted = state.muted;
    if (Math.abs(el.volume - state.volume) > 0.001) el.volume = state.volume;
  });
  el.addEventListener('volumechange', () => {
    usePlayerVolume.getState().syncFromElement(el.volume, el.muted);
  });
}
let token = 0;
let pollTimer = 0;
let points: AudioTimepoint[] = [];
let pointsChapterId = '';
let pendingSeekMs = -1;
let backup = '';
let chapterPoints: AudioTimepoint[] = [];
let queue: AudioNarrationSegment[] = [];
let queueIndex = 0;
let endedHandler: (() => void) | null = null;
let textToken = 0;
let seekNarratorChapterPara: ((para: number) => boolean) | null = null;
let manualSeekAtMs = -1;
const catalogJobs = new Map<string, Promise<void>>();
const narrationTextCache = new Map<string, { script: NarrationParagraph[]; cues: NarrationCue[] }>();
const NARRATION_TEXT_TIMEOUT = 20_000;

const isNarrationScriptPending = (e: unknown) => {
  if (typeof e === 'string' && (e.includes('narration_script_pending') || e.includes('文稿正在制作中'))) {
    return true;
  }
  const err = e as { message?: unknown; code?: unknown; data?: unknown } | null;
  let data = '';
  try {
    data = JSON.stringify(err?.data ?? {});
  } catch {
    data = '';
  }
  return [err?.message, err?.code, data, humanizeError(e, '')].some((value) => {
    const text = String(value ?? '');
    return text.includes('narration_script_pending') || text.includes('文稿正在制作中');
  });
};

async function requestNarrationText(abookId: string, itemId: string, force = false) {
  const st = useAudio.getState();
  if (!st.open || !abookId || !itemId || st.narrationItemId !== itemId) return;
  if (st.bookMode === 'ai') {
    if (st.narrationTextLoading) useAudio.setState({ narrationTextLoading: false, narrationTextError: '' });
    return;
  }
  const cacheKey = `${abookId}:${itemId}`;
  const cached = narrationTextCache.get(cacheKey);
  if (cached && !force) {
    if (useAudio.getState().narrationItemId !== itemId) return;
    useAudio.setState({
      narrationScript: cached.script,
      narrationCues: cached.cues,
      narrationTextLoading: false,
      narrationTextError: '',
      narrationTextPending: cached.script.length === 0,
    });
    return;
  }
  const tk = ++textToken;
  let timer = 0;
  let timedOut = false;
  useAudio.setState({ narrationTextLoading: true, narrationTextError: '', narrationTextPending: false });
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => {
        timedOut = true;
        reject(new Error('主播稿加载超时'));
      }, NARRATION_TEXT_TIMEOUT);
    });
    const [script, cues] = await Promise.race([
      Promise.all([
        api.narrationScript(abookId, itemId),
        api.narrationCues(abookId, itemId).catch(() => [] as NarrationCue[]),
      ]),
      timeout,
    ]);
    if (tk !== textToken || useAudio.getState().narrationItemId !== itemId) return;
    const paragraphs = script.paragraphs || [];
    const data = { script: paragraphs, cues: cues || [] };
    narrationTextCache.set(cacheKey, data);
    while (narrationTextCache.size > 80) {
      const oldest = narrationTextCache.keys().next().value;
      if (oldest === undefined) break;
      narrationTextCache.delete(oldest);
    }
    useAudio.setState({
      narrationScript: data.script,
      narrationCues: data.cues,
      narrationTextLoading: false,
      narrationTextError: '',
      narrationTextPending: paragraphs.length === 0,
    });
  } catch (e) {
    if (tk !== textToken || useAudio.getState().narrationItemId !== itemId) return;
    const pending = !timedOut && isNarrationScriptPending(e);
    useAudio.setState({
      narrationTextLoading: false,
      narrationTextPending: pending,
      narrationTextError: pending
        ? ''
        : timedOut
          ? '主播稿加载超时，请重试'
          : humanizeError(e, '主播稿加载失败'),
    });
  } finally {
    if (timer) window.clearTimeout(timer);
  }
}
let activeBook: Book | null = null;
let activeBookId = '';
let sleepPaused = false;
const metaJobs = new Map<string, Promise<Book | null>>();

/**
 * 听书起播/记进度时补齐书籍元数据，只用于听书历史展示，不修改书架。
 * 动态 import bookshelf 仅读取已有条目，避免 audio <-> bookshelf 的循环依赖。
 * 失败不阻断播放；已有书籍对象时不再多拉一次详情。
 */
function ensureAudioBook(bookId: string): Promise<Book | null> {
  const cached = peekCatalog(bookId)?.book;
  if (cached && activeBookId === bookId) activeBook = { ...cached, audio: true };
  const running = metaJobs.get(bookId);
  if (running) return running;

  const job = (async () => {
    try {
      const { useBookshelf } = await import('@/stores/bookshelf');
      const shelf = useBookshelf.getState();
      const existing = shelf.items.find((it) => it.book.id === bookId)?.book;
      let book = existing
        ? { ...existing, audio: true }
        : cached
          ? { ...cached, audio: true }
          : null;
      if (!book) {
        const detail = await api.bookDetail(bookId).catch(() => null);
        if (detail) book = { ...detail, audio: true };
      }
      if (!book) return null;
      if (activeBookId === bookId) activeBook = book;
      return book;
    } catch (err) {
      console.warn('加载听书书籍信息失败', err);
      return null;
    }
  })();
  metaJobs.set(bookId, job);
  void job.finally(() => metaJobs.delete(bookId));
  return job;
}

type PreviewData = { content: string; paraIdx: number[] };
const PREVIEW_CACHE_SIZE = 4;
const previewCache = new Map<string, PreviewData>();
const previewLoads = new Map<string, Promise<PreviewData>>();
let previewToken = 0;

const rememberPreview = (id: string, data: PreviewData) => {
  previewCache.delete(id);
  previewCache.set(id, data);
  while (previewCache.size > PREVIEW_CACHE_SIZE) {
    const oldest = previewCache.keys().next().value;
    if (oldest === undefined) break;
    previewCache.delete(oldest);
  }
};

const loadPreview = (id: string): Promise<PreviewData> => {
  const hit = previewCache.get(id);
  if (hit) {
    previewCache.delete(id);
    previewCache.set(id, hit);
    return Promise.resolve(hit);
  }
  const pending = previewLoads.get(id);
  if (pending) return pending;
  const p = api.chapterContent(id)
    .then((r) => {
      const data = { content: r.content || '', paraIdx: r.paraIdx || [] };
      rememberPreview(id, data);
      return data;
    })
    .finally(() => {
      previewLoads.delete(id);
    });
  previewLoads.set(id, p);
  return p;
};

const stopPoll = () => {
  if (pollTimer) {
    window.clearInterval(pollTimer);
    pollTimer = 0;
  }
};

export const useAudio = create<AudioState>((set, get) => {
  const chapterOf = (id: string) => get().chapters.find((c) => c.id === id);

  const rememberListen = (st: AudioState, chId: string, chTitle: string, chIndex: number) => {
    const narrator = st.toneKey.startsWith('abook:');
    const episode = narrator
      ? st.narrationEpisodes.find((item) => item.id === st.narrationItemId)
      : undefined;
    rememberAudioListen({
      bookId: st.bookId,
      bookTitle: st.bookTitle,
      chapterId: chId,
      chapterTitle: chTitle,
      chapterIndex: Math.max(0, chIndex),
      chapters: st.chapters.length,
      book: activeBook?.id === st.bookId ? activeBook : null,
      abookId: narrator ? st.toneKey.slice(6) : null,
      toneKey: st.toneKey || undefined,
      toneLabel: st.tones.find((tone) => tone.key === st.toneKey)?.title,
      episodeId: narrator ? st.narrationItemId || undefined : null,
      episodeTitle: narrator
        ? episode?.title || (st.narrationDirect ? undefined : st.chapterTitle) || undefined
        : null,
      episodeIndex: narrator
        ? episode?.index ?? (st.narrationIndex >= 0 ? st.narrationIndex : undefined)
        : null,
      positionSec: Math.max(0, Number(st.time.cur) || 0),
    });
  };

  let historySavedAt = 0;
  const saveHistory = (force = false) => {
    const st = get();
    if (!st.open || !st.bookId) return;
    const now = Date.now();
    if (!force && now - historySavedAt < 5000) return;
    historySavedAt = now;
    const chapter = st.chapters.find((item) => item.id === st.chapterId);
    rememberListen(
      st,
      st.chapterId,
      chapter?.title || st.chapterTitle,
      st.chapters.findIndex((item) => item.id === st.chapterId),
    );
  };

  const pollProgress = (tk: number, chId: string, toneId: string) => {
    stopPoll();
    set({ prep: { stage: 'download', percent: 0 } });
    pollTimer = window.setInterval(async () => {
      if (tk !== token) { stopPoll(); return; }
      try {
        const r = await fetch('/audio-progress?item=' + encodeURIComponent(chId) + '&tone=' + encodeURIComponent(toneId));
        if (!r.ok) return;
        const p = (await r.json()) as PrepProgress;
        if (tk !== token) { stopPoll(); return; }
        set({ prep: p });
        if (p.stage === 'error' || p.percent >= 100) stopPoll();
      } catch { /* 进度拿不到不影响播放 */ }
    }, 350);
  };

  const syncProgress = async (tk: number, chId: string) => {
    const st = get();
    if (tk !== token || !st.bookId) return;
    const bookId = st.bookId;
    const chapter = st.chapters.find((c) => c.id === chId);
    const chapterTitle = chapter?.title || st.chapterTitle;
    const index = st.chapters.findIndex((c) => c.id === chId);
    const total = st.chapters.length;
    rememberListen(st, chId, chapterTitle, index);
    if (index < 0) return;

    await ensureAudioBook(bookId);
    if (tk !== token || get().bookId !== bookId) return;
    const progress = total > 0 ? Math.min(1, (index + 1) / total) : 0;
    const { useBookshelf } = await import('@/stores/bookshelf');
    const shelf = useBookshelf.getState();
    if (shelf.isInShelf(bookId)) {
      void shelf
        .updateProgress(bookId, chId, chapterTitle, index, total)
        .catch(() => undefined);
    } else {
      // 未收藏的书只记录云端阅读进度与本地听书历史，绝不写进书架。
      void api.updateCloudProgress(bookId, chId, index, progress).catch(() => undefined);
    }
  };

  const fetchNarrationCatalog = (abookId: string): Promise<void> => {
    const abook = abookId.trim();
    if (!abook) return Promise.resolve();
    const pending = catalogJobs.get(abook);
    if (pending) return pending;
    const setCatalog = (list: NarrationEpisode[]) => {
      const st = get();
      if (!st.toneKey.startsWith('abook:') || st.toneKey.slice(6) !== abook) return;
      const current = list.find((ep) => ep.id === st.narrationItemId);
      set({ narrationEpisodes: list, narrationIndex: current?.index ?? st.narrationIndex });
    };
    const localFallback = (): NarrationEpisode[] => {
      const record = readLocalAudioHistory().find((it) => it.book.id === get().bookId);
      const ids = record?.episodeCache?.[abook] || [];
      return ids.map((id, index) => ({
        id,
        title: id === record?.episodeId && record.episodeTitle ? record.episodeTitle : `第${index + 1}集`,
        index: id === record?.episodeId && typeof record.episodeIndex === 'number' ? record.episodeIndex : index,
      }));
    };
    const job = api.narrationCatalog(abook).then((list) => {
      if (list.length) setCatalog(list);
      else {
        const fallback = localFallback();
        if (fallback.length) setCatalog(fallback);
      }
    }).catch(() => {
      const fallback = localFallback();
      if (fallback.length) setCatalog(fallback);
    }).finally(() => {
      catalogJobs.delete(abook);
    });
    catalogJobs.set(abook, job);
    return job;
  };

  const failPlayback = (tk: number, tone: string) => {
    if (tk !== token) return;
    if (!tone.startsWith('abook:') && backup) {
      el.src = backup;
      backup = '';
      el.play().catch(() => undefined);
      return;
    }
    stopPoll();
    set({
      loading: false,
      playing: false,
      error: tone.startsWith('abook:') ? '主播音频加载失败，点击播放键重试' : '音频加载失败',
    });
  };

  const playChapter = async (
    chId: string, para: number, tone: string, allowFallback = true, tried: string[] = [],
    narrationSelection?: NarrationSelection, manualPara = -1, advanceIfDone = false, resumeSec = 0,
  ) => {
    const tk = ++token;
    sleepPaused = false;
    el.pause();
    stopPoll();
    points = [];
    pointsChapterId = '';
    pendingSeekMs = -1;
    chapterPoints = [];
    queue = [];
    queueIndex = 0;
    endedHandler = null;
    seekNarratorChapterPara = null;
    manualSeekAtMs = -1;
    backup = '';
    const chapter = chapterOf(chId);
    const previous = get();
    const narrator = tone.startsWith('abook:');
    const preserveNarrationText = tone.startsWith('abook:')
      && previous.toneKey === tone
      && previous.chapterId === chId
      && !previous.narrationDirect;
    const selectionItemId = narrationSelection?.itemId || '';
    set({
      chapterId: chId,
      chapterTitle: chapter?.title || '',
      para,
      loading: true,
      error: '',
      prep: null,
      time: { cur: 0, total: NaN },
      narrationDirect: false,
      narrationChapterMarks: [],
      narrationManualPara: narrator ? -1 : manualPara,
      ...(preserveNarrationText ? {} : {
        narrationItemId: selectionItemId,
        narrationIndex: narrationSelection?.index ?? -1,
        narrationScript: [],
        narrationCues: [],
        narrationScriptPara: -1,
        narrationTextError: '',
        narrationTextPending: false,
      }),
    });
    try {
      const abook = narrator ? (tone.slice(6) || get().audioBookId) : '';
      const info: AudioNarration = narrator
        ? await api.audioNarration(get().bookId, chId, abook)
        : await Promise.all([
          api.audioPlayInfo(chId, Number(tone)),
          api.audioTimepoints(get().bookId, chId, Number(tone)).catch(() => [] as AudioTimepoint[]),
        ]).then(([i, pts]) => ({ ...i, points: pts }));
      if (tk !== token) return;
      if (narrator) {
        let queueGeneration = 0;
        const rawSegments = Array.isArray(info.segments) ? info.segments : [];
        queue = rawSegments.length
          ? rawSegments.filter((seg) => !!(seg.proxyUrl || seg.url))
          : [{
            itemId: info.audioItemId || '',
            url: info.url,
            backupUrl: info.backupUrl,
            proxyUrl: info.proxyUrl,
            points: info.points || [],
          }];
        chapterPoints = (info.allPoints?.length ? info.allPoints : queue.flatMap((seg, index) =>
          (seg.points || []).map((point) => ({ ...point, segment: index, audioItemId: seg.itemId }))));
        pointsChapterId = chId;
        let startSegment = 0;
        let startMs = 0;
        let startPara: number | undefined;
        if (chapterPoints.length) {
          // 这一段音频有时从上一章中途开始，para 为 0 也必须跳到本章首段的起点，不能从整集 0 秒起播。
          const wanted = para > 0 ? para : 0;
          const from = chapterPoints.find((p) => p.para !== TITLE_PARA && p.para >= wanted);
          if (from) {
            startSegment = Math.max(0, from.segment || 0);
            startMs = Math.max(0, from.start || 0);
            startPara = Math.max(0, from.para);
          } else if (para > 0) {
            // 自动续播时请求的段已超出本章末段：接着下一章，而不是从本章开头重播。
            if (advanceIfDone) {
              const chapterIndex = get().chapters.findIndex((c) => c.id === chId);
              const nextChapter = get().chapters[chapterIndex + 1];
              if (nextChapter) {
                void playChapter(nextChapter.id, 0, tone);
                return;
              }
              set({ playing: false, loading: false });
              return;
            }
            toastInfo('本章真人主播音频暂未支持听读同步');
          }
        } else if (para > 0) {
          toastInfo('本章真人主播音频暂未支持听读同步');
        }
        if (abook) void fetchNarrationCatalog(abook);
        const playQueueAt = async (index: number, seekMs = 0, targetPara?: number): Promise<boolean> => {
          if (tk !== token || index < 0 || index >= queue.length) return false;
          const generation = ++queueGeneration;
          const seg = queue[index];
          const clipStartMs = Math.max(0, Number(seg.startMs) || 0);
          const startAtMs = Math.max(clipStartMs, seekMs || 0);
          queueIndex = index;
          points = seg.points || [];
          pendingSeekMs = startAtMs > 0 ? startAtMs : -1;
          backup = '';
          const episodes = get().narrationEpisodes;
          const ep = episodes.find((item) => item.id === seg.itemId);
          const epIndex = ep?.index ?? seg.index ?? -1;
          const sameText = get().narrationItemId === seg.itemId;
          set({
            narrationItemId: seg.itemId,
            narrationIndex: epIndex,
            chapterTitle: seg.title || ep?.title || chapter?.title || '',
            para: targetPara ?? (index === 0 ? para : (points[0]?.para ?? get().para)),
            loading: true,
            error: '',
            time: { cur: startAtMs / 1000, total: seg.duration || NaN },
            narrationChapterMarks: [],
            ...(sameText ? {} : {
              narrationScript: [],
              narrationCues: [],
              narrationScriptPara: -1,
              narrationManualPara: -1,
            }),
          });
          if (abook && seg.itemId) {
            void requestNarrationText(abook, seg.itemId);
            pollProgress(tk, seg.itemId, '0');
            const itemId = seg.itemId;
            void api.narrationEpisodeLocation(abook, itemId).then((location) => {
              if (tk !== token || generation !== queueGeneration) return;
              const marks = (location.marks || [])
                .filter((mark) => !!mark.chapterId)
                .slice()
                .sort((a, b) => a.startMs - b.startMs);
              if (!marks.length) return;
              const current = get();
              if (!current.open || current.narrationItemId !== itemId) return;
              const liveMs = Math.max(0, current.time.cur) * 1000;
              const probeMs = pendingSeekMs >= 0 ? Math.max(pendingSeekMs, liveMs) : liveMs;
              const active = narrationMarkAt(marks, probeMs);
              if (!active?.chapterId) return;
              set({
                narrationChapterMarks: marks,
                chapterId: active.chapterId,
                ...(active.para >= 0 ? { para: active.para } : {}),
              });
            }).catch(() => undefined);
          }
          el.onerror = () => {
            if (generation === queueGeneration) failPlayback(tk, tone);
          };
          el.onloadedmetadata = () => {
            if (generation !== queueGeneration || tk !== token) return;
            if (startAtMs > 0) el.currentTime = startAtMs / 1000;
            pendingSeekMs = -1;
            el.onloadedmetadata = null;
          };
          endedHandler = () => {
            if (tk !== token || generation !== queueGeneration) return;
            if (index + 1 < queue.length) {
              void playQueueAt(index + 1);
              return;
            }
            const current = get();
            // 跨章分集：本集已经播进了后面的章节，按当前章节/段落接着播，别回到起播章重播。
            if (current.narrationChapterMarks.length && current.chapterId && current.chapterId !== chId) {
              void playChapter(
                current.chapterId, Math.max(0, current.para) + 1, tone, true, [], undefined, -1, true,
              );
              return;
            }
            const novelIndex = current.chapters.findIndex((c) => c.id === chId);
            const nextChapter = current.chapters[novelIndex + 1];
            if (nextChapter) void playChapter(nextChapter.id, 0, tone);
            else set({ playing: false });
          };
          el.src = seg.proxyUrl || seg.url;
          el.playbackRate = get().rate;
          try {
            await el.play();
            const live = tk === token && generation === queueGeneration;
            if (live && abook && seg.itemId) {
              void api.preheatNarrationNext?.(abook, seg.itemId).catch(() => undefined);
            }
            return live;
          } catch (e) {
            if (tk !== token || generation !== queueGeneration) return false;
            if (e instanceof DOMException && e.name === 'AbortError') return false;
            failPlayback(tk, tone);
            return false;
          }
        };
        seekNarratorChapterPara = (wanted: number) => {
          const match = chapterPoints.find((p) => p.para !== TITLE_PARA && p.para >= wanted);
          if (!match) return false;
          const index = Math.max(0, match.segment || 0);
          if (index === queueIndex) {
            const active = queue[queueIndex];
            el.currentTime = Math.max(Number(active?.startMs) || 0, match.start || 0) / 1000;
            pendingSeekMs = -1;
            set({ para: wanted });
            return true;
          }
          void playQueueAt(index, match.start || 0, wanted);
          return true;
        };
        const ok = await playQueueAt(startSegment, startMs, startPara);
        if (ok) void syncProgress(tk, chId).catch(() => undefined);
      } else {
        const ttsInfo = info as AudioNarration;
        const url = ttsInfo.proxyUrl || ttsInfo.url;
        backup = ttsInfo.backupUrl;
        pollProgress(tk, chId, tone);
        points = ttsInfo.points || [];
        pointsChapterId = chId;
        const resumeAt = Number.isFinite(resumeSec) && resumeSec > 0 ? resumeSec : 0;
        const targetPara = get().narrationManualPara >= 0 ? get().narrationManualPara : para;
        const targetPoint = targetPara > 0
          ? points.find((p) => p.para !== TITLE_PARA && p.para >= targetPara)
          : undefined;
        if (resumeAt > 0) manualSeekAtMs = resumeAt * 1000;
        else if (targetPoint) manualSeekAtMs = targetPoint.start;
        else if (targetPara === 0) manualSeekAtMs = 0;
        el.onerror = () => failPlayback(tk, tone);
        el.onloadedmetadata = () => {
          if (tk !== token) return;
          if (resumeAt > 0) {
            const duration = Number.isFinite(el.duration) ? el.duration : 0;
            el.currentTime = duration > 0 && resumeAt >= duration - 1 ? 0 : resumeAt;
            manualSeekAtMs = el.currentTime * 1000;
            el.onloadedmetadata = null;
            return;
          }
          const wanted = get().narrationManualPara >= 0 ? get().narrationManualPara : targetPara;
          const point = wanted > 0
            ? points.find((p) => p.para !== TITLE_PARA && p.para >= wanted)
            : undefined;
          if (point) {
            manualSeekAtMs = point.start;
            el.currentTime = point.start / 1000;
          } else if (wanted === 0) {
            manualSeekAtMs = 0;
            el.currentTime = 0;
          }
          el.onloadedmetadata = null;
        };
        endedHandler = null;
        el.src = url;
        el.playbackRate = get().rate;
        await el.play();
        if (tk === token) void syncProgress(tk, chId).catch(() => undefined);
      }
    } catch (e) {
      if (tk !== token) return;
      if (allowFallback && tone.startsWith('abook:') && isMissingNarrationError(e)) {
        const tts = get().tones.find((t) => t.kind === 'tts' && !tried.includes(t.key));
        if (tts) {
          set({ toneKey: tts.key, fallbackFrom: tone });
          toastInfo('本章暂无主播音轨，已切换为 AI 音色');
          void playChapter(chId, para, tts.key, false, [...tried, tts.key], {
            itemId: previous.narrationItemId,
            index: previous.narrationIndex,
          });
          return;
        }
      }
      stopPoll();
      set({ loading: false, playing: false });
      if (e instanceof DOMException && e.name === 'AbortError') return;
      if (e instanceof DOMException && e.name === 'NotSupportedError') {
        set({
          loading: false,
          playing: false,
          error: tone.startsWith('abook:') ? '主播音频加载失败，点击播放键重试' : '当前音频格式无法播放',
        });
        return;
      }
      set({
        error: tone.startsWith('abook:')
          ? `${humanizeError(e, '主播音频加载失败')}，点击播放键重试`
          : humanizeError(e, '播放失败'),
      });
    }
  };

  const playEpisode = async (itemId: string, resumeSec = 0) => {
    const st = get();
    const abook = st.toneKey.startsWith('abook:') ? st.toneKey.slice(6) : st.audioBookId;
    const id = itemId.trim();
    if (!st.open || !abook || !id || !st.toneKey.startsWith('abook:')) return;
    const resumeAt = Number.isFinite(resumeSec) && resumeSec > 0 ? resumeSec : 0;
    const tk = ++token;
    sleepPaused = false;
    el.pause();
    stopPoll();
    textToken++;
    points = [];
    pointsChapterId = '';
    pendingSeekMs = -1;
    chapterPoints = [];
    queue = [{ itemId: id, url: '', backupUrl: '', points: [] }];
    queueIndex = 0;
    endedHandler = null;
    seekNarratorChapterPara = null;
    const episode = st.narrationEpisodes.find((ep) => ep.id === id);
    const sameEpisode = st.narrationDirect && st.narrationItemId === id;
    set({
      loading: true,
      error: '',
      prep: null,
      narrationDirect: true,
      narrationItemId: id,
      narrationIndex: episode?.index ?? st.narrationIndex,
      narrationChapterMarks: [],
      chapterTitle: episode?.title || st.chapterTitle,
      para: -1,
      ...(sameEpisode ? {} : {
        narrationScript: [],
        narrationCues: [],
        narrationScriptPara: -1,
        narrationManualPara: -1,
      }),
      narrationTextError: '',
      narrationTextPending: false,
      time: { cur: resumeAt, total: NaN },
    });
    void requestNarrationText(abook, id);
    void api.narrationEpisodeLocation(abook, id).then((location) => {
      if (tk !== token) return;
      const marks = (location.marks || [])
        .filter((mark) => !!mark.chapterId)
        .slice()
        .sort((a, b) => a.startMs - b.startMs);
      if (!marks.length) return;
      const current = get();
      if (!current.open || current.bookId !== st.bookId || current.narrationItemId !== id) return;
      const active = narrationMarkAt(marks, Math.max(0, current.time.cur) * 1000);
      if (!active?.chapterId) return;
      set({
        narrationChapterMarks: marks,
        chapterId: active.chapterId,
        ...(active.para >= 0 ? { para: active.para } : {}),
      });
      void syncProgress(tk, active.chapterId).catch(() => undefined);
    }).catch(() => undefined);
    pollProgress(tk, id, '0');
    try {
      const info = await api.audioPlayInfo(id, 0);
      if (tk !== token) return;
      const url = info.proxyUrl || info.url;
      backup = '';
      queue = [{
        itemId: id,
        title: episode?.title,
        index: episode?.index,
        url: info.url,
        backupUrl: info.backupUrl,
        proxyUrl: info.proxyUrl,
        duration: (info as { duration?: number }).duration,
        points: [],
      }];
      const fail = () => {
        if (tk !== token) return;
        set({ loading: false, playing: false, error: '本集加载失败，点击播放键重试' });
      };
      el.onerror = fail;
      el.onloadedmetadata = null;
      endedHandler = () => {
        if (tk === token && !get().step(1)) set({ playing: false });
      };
      el.src = url;
      el.playbackRate = get().rate;
      await el.play();
      if (tk !== token) return;
      if (resumeAt > 0) {
        const duration = Number.isFinite(el.duration) ? el.duration : 0;
        el.currentTime = duration > 0 && resumeAt >= duration - 1 ? 0 : resumeAt;
        set({ time: { cur: el.currentTime, total: el.duration } });
      }
      void api.preheatNarrationNext?.(abook, id).catch(() => undefined);
      await fetchNarrationCatalog(abook);
      if (tk !== token) return;
      const current = get();
      const loadedEpisode = current.narrationEpisodes.find((episode) => episode.id === id);
      if (loadedEpisode && (current.chapterTitle !== loadedEpisode.title || current.narrationIndex !== loadedEpisode.index)) {
        set({ chapterTitle: loadedEpisode.title, narrationIndex: loadedEpisode.index });
      }
      const novelChapter = current.chapters.find((chapter) => chapter.id === current.chapterId);
      rememberListen(
        get(),
        current.chapterId,
        novelChapter?.title || '',
        current.chapters.findIndex((chapter) => chapter.id === current.chapterId),
      );
    } catch (e) {
      if (tk !== token) return;
      stopPoll();
      if (e instanceof DOMException && e.name === 'AbortError') return;
      const message = e instanceof DOMException && e.name === 'NotSupportedError'
        ? '本集音频加载失败，点击播放键重试'
        : `${humanizeError(e, '本集播放失败')}，点击播放键重试`;
      set({ loading: false, playing: false, error: message });
    }
  };

  return {
    open: false,
    bookId: '',
    audioBookId: '',
    bookTitle: '',
    chapterId: '',
    chapterTitle: '',
    para: 0,
    currentText: '',
    currentTexts: [],
    chapters: [],
    tones: [],
    bookMode: 'unknown',
    toneKey: '',
    narrationEpisodes: [],
    narrationItemId: '',
    narrationIndex: -1,
    narrationChapterMarks: [],
    narrationDirect: false,
    narrationScript: [],
    narrationCues: [],
    narrationScriptPara: -1,
    narrationManualPara: -1,
    narrationTextLoading: false,
    narrationTextError: '',
    narrationTextPending: false,
    fallbackFrom: '',
    rate: AUDIO_RATES.includes(load(RATE_KEY)) ? load(RATE_KEY) : 1,
    playing: false,
    loading: false,
    time: { cur: 0, total: NaN },
    error: '',
    prep: null,
    sleepTimer: null,

    start: async ({ bookId, bookTitle, chapterId, para, toneKey: preferredTone, episodeId, manualHighlight, tones: prefetchedTones, autoNarration, resumeSec }) => {
      const chapters = useReader.getState().chapters;
      activeBookId = bookId;
      const cachedBook = peekCatalog(bookId)?.book;
      const knownBook = cachedBook || (activeBook?.id === bookId ? activeBook : null);
      activeBook = knownBook ? { ...knownBook, audio: true } : null;
      void ensureAudioBook(bookId);
      // 已经在听另一本书时切过来：音色列表要按新书重新拉，不能沿用旧书的 key
      const freshBook = get().open && get().bookId !== bookId;
      const previousTone = get().toneKey;
      // 指定了主播音色就立刻落盘，口播稿面板不必等音色接口返回才知道该拉哪个 abook 的目录
      const toneChanged = !!preferredTone && preferredTone !== previousTone;
      const prefetched = prefetchedTones && prefetchedTones.length ? prefetchedTones : null;
      set({
        open: true,
        bookId,
        audioBookId: knownBook?.audioBookId || '',
        bookTitle,
        chapters,
        chapterId,
        chapterTitle: chapters.find((c) => c.id === chapterId)?.title || '',
        para,
        currentText: '',
        currentTexts: [],
        tones: prefetched || (freshBook ? [] : get().tones),
        bookMode: prefetched ? audioModeOfTones(prefetched) : (freshBook ? 'unknown' : get().bookMode),
        toneKey: preferredTone || (freshBook ? '' : previousTone),
        narrationEpisodes: freshBook || toneChanged ? [] : get().narrationEpisodes,
        narrationItemId: '',
        narrationIndex: -1,
        narrationChapterMarks: [],
        narrationDirect: false,
        narrationScript: [],
        narrationCues: [],
        narrationScriptPara: -1,
        narrationManualPara: -1,
        narrationTextLoading: false,
        narrationTextError: '',
        narrationTextPending: false,
        fallbackFrom: '',
        error: '',
      });
      try {
        let list: AudioTone[] = [];
        if (prefetched) {
          list = prefetched;
        } else {
          try {
            list = await api.audioTones(bookId);
          } catch (toneError) {
            // 音色列表要联网，但断网时本地缓存的音频照样能播。先用缓存试探：
            // 能拿到播放地址就合成最小音色列表继续起播，不把断网误报成"无音色"。
            const fallback = await offlineToneProbe(bookId, episodeId || chapterId, get().audioBookId, preferredTone);
            if (!fallback.length) throw toneError;
            list = fallback;
            set({ tones: list, bookMode: audioModeOfTones(list) });
          }
        }
        if (get().bookId !== bookId || !get().open) return;
        set({ tones: list, bookMode: audioModeOfTones(list) });
        if (!list.length) {
          set({ loading: false, error: '这本书暂不支持听书' });
          return;
        }
        const saved = preferredTone || savedToneForBook(bookId);
        const tone = list.find((t) => t.key === saved)
          || list.find((t) => t.kind === 'narrator')
          || list.find((t) => t.kind === 'tts')
          || list[0];
        set({ toneKey: tone.key });
        if (!preferredTone) rememberToneForBook(bookId, tone.key);
        if (autoNarration && tone.kind === 'narrator') {
          window.dispatchEvent(new CustomEvent('fq:open-narration'));
        }
        const tabQuery = new URLSearchParams({ listen: '1' });
        if (tone.key.startsWith('abook:')) tabQuery.set('abook', tone.key.slice(6));
        useSidebarTabs.getState().openTab({
          bookId,
          title: bookTitle || knownBook?.title || bookId,
          cover: knownBook?.cover || '',
          kind: 'audio',
          href: `/reader/${bookId}/${chapterId}?${tabQuery.toString()}`,
        });
        if (episodeId && tone.kind === 'narrator') {
          await playEpisode(episodeId, resumeSec);
          return;
        }
        const resumeAt = tone.kind === 'narrator' ? 0 : Number(resumeSec) || 0;
        await playChapter(chapterId, para, tone.key, true, [], undefined, manualHighlight ? para : -1, false, resumeAt);
      } catch (e) {
        if (get().bookId !== bookId) return;
        set({ tones: [], bookMode: 'unknown', loading: false, error: humanizeError(e, '获取音色失败') });
      }
    },

    close: () => {
      saveHistory(true);
      token++;
      previewToken++;
      activeBookId = '';
      activeBook = null;
      sleepPaused = false;
      clearSleepTimer();
      stopPoll();
      points = [];
      chapterPoints = [];
      queue = [];
      pointsChapterId = '';
      pendingSeekMs = -1;
      el.pause();
      el.removeAttribute('src');
      set({
        open: false,
        audioBookId: '',
        playing: false,
        loading: false,
        error: '',
        prep: null,
        chapterId: '',
        chapterTitle: '',
        para: 0,
        currentText: '',
        currentTexts: [],
        tones: [],
        bookMode: 'unknown',
        toneKey: '',
        narrationEpisodes: [],
        narrationItemId: '',
        narrationIndex: -1,
        narrationChapterMarks: [],
        narrationDirect: false,
        narrationScript: [],
        narrationCues: [],
        narrationScriptPara: -1,
        narrationManualPara: -1,
        narrationTextLoading: false,
        narrationTextError: '',
        narrationTextPending: false,
        fallbackFrom: '',
        sleepTimer: null,
        time: { cur: 0, total: NaN },
      });
    },

    toggle: () => {
      if (get().error || sleepPaused) {
        sleepPaused = false;
        clearSleepTimer();
        useAudio.setState({ sleepTimer: null, error: '' });
        const st = get();
        if (st.toneKey.startsWith('abook:') && st.narrationDirect && st.narrationItemId) {
          void playEpisode(st.narrationItemId);
        } else {
          void playChapter(st.chapterId, Math.max(0, st.para), st.toneKey);
        }
      } else if (el.paused) {
        clearSleepTimer();
        useAudio.setState({ sleepTimer: null });
        el.play().catch(() => useAudio.setState({ playing: false, loading: false }));
      } else {
        el.pause();
      }
    },

    step: (delta) => {
      const { chapters, chapterId, toneKey, narrationItemId, narrationIndex, audioBookId } = get();
      if (toneKey.startsWith('abook:')) {
        const abook = toneKey.slice(6) || audioBookId;
        const run = async () => {
          let list = get().narrationEpisodes;
          if (!list.length && abook) {
            await fetchNarrationCatalog(abook);
            list = get().narrationEpisodes;
          }
          const current = list.findIndex((ep) => ep.id === narrationItemId);
          const at = current >= 0 ? current : narrationIndex;
          const next = list[at + delta];
          if (next) await playEpisode(next.id);
          else if (get().narrationDirect) set({ playing: false });
        };
        void run();
        return true;
      }
      const i = chapters.findIndex((c) => c.id === chapterId);
      const next = chapters[i + delta];
      if (!next) return false;
      void playChapter(next.id, 0, toneKey);
      return true;
    },

    playEpisode,

    loadNarrationCatalog: async () => {
      const st = get();
      if (st.bookMode === 'ai') return;
      const abook = st.toneKey.startsWith('abook:') ? st.toneKey.slice(6) : st.audioBookId;
      if (abook) await fetchNarrationCatalog(abook);
    },

    seekNarrationPara: (paraIndex: number) => {
      const st = get();
      if (!st.narrationCues.length) return;
      const paragraph = st.narrationScript.find((item) => item.index === paraIndex);
      const aliases = new Set<number>([paraIndex]);
      if (paragraph) {
        aliases.add(paragraph.index);
        if (paragraph.idx >= 0) aliases.add(paragraph.idx);
      }
      const cue = st.narrationCues.find((item) =>
        aliases.has(item.para) || aliases.has(item.endPara)
        || (paragraph?.idx ?? -1) >= 0 && item.para >= paragraph!.idx && item.para <= paragraph!.idx + 1);
      if (!cue) return;
      const targetMs = Math.max(0, cue.start);
      if (isFinite(el.duration) && targetMs / 1000 <= el.duration) {
        el.pause();
        el.currentTime = targetMs / 1000;
        el.play().catch(() => undefined);
      }
      set({ narrationScriptPara: paraIndex });
    },

    retryNarrationText: () => {
      const st = get();
      if (st.bookMode === 'ai') return;
      const abook = st.toneKey.startsWith('abook:') ? st.toneKey.slice(6) : st.audioBookId;
      if (abook && st.narrationItemId) void requestNarrationText(abook, st.narrationItemId, true);
    },

    changeTone: (key) => {
      set({ toneKey: key, fallbackFrom: '' });
      rememberToneForBook(get().bookId, key);
      void playChapter(get().chapterId, Math.max(0, get().para), key);
    },

    changeRate: (v) => {
      set({ rate: v });
      keep(RATE_KEY, v);
      el.playbackRate = v;
    },
    pause: () => {
      el.pause();
      saveHistory(true);
    },
    saveHistory,
    resume: () => {
      const st = get();
      if (!st.open) return;
      el.play().catch(() => useAudio.setState({ playing: false, loading: false }));
    },
    // 实际启动/取消定时器（模块级函数见文件末尾）
    setSleepTimer: (t) => applySleepTimer(t),

    seekPara: (chapterId, para) => {
      const st = get();
      if (!st.open) return;
      if (chapterId !== st.chapterId) {
        const manualPara = st.toneKey.startsWith('abook:') ? -1 : para;
        void playChapter(chapterId, para, st.toneKey, true, [], undefined, manualPara);
        return;
      }
      if (st.toneKey.startsWith('abook:')) {
        if (seekNarratorChapterPara?.(para)) return;
        if (st.narrationDirect) {
          void playChapter(chapterId, para, st.toneKey);
          return;
        }
        toastInfo('本章真人主播音频暂未支持听读同步');
        return;
      }
      set({ para, narrationManualPara: para });
      const p = para > 0
        ? points.find((t) => t.para !== TITLE_PARA && t.para >= para)
        : undefined;
      if (p) {
        manualSeekAtMs = p.start;
        el.currentTime = p.start / 1000;
        return;
      }
      if (para > 0) {
        // 主播音频的剧本段落和正文对不上时，不能再 playChapter 从 0 重播；
        // 要么就近落到最后一个时间点，要么明确提示不支持同步。
        const last = [...points].reverse().find((t) => t.para !== TITLE_PARA);
        if (last && !st.toneKey.startsWith('abook:')) {
          manualSeekAtMs = last.start;
          el.currentTime = last.start / 1000;
        } else toastInfo('本章暂未支持听读同步');
        return;
      }
      manualSeekAtMs = 0;
      el.currentTime = 0;
    },

    /** 按时间秒跳进度；时间轴未就绪时回退到段落 */
    seek: (sec: number) => {
      const st = get();
      if (!st.open) return;
      if (!isFinite(st.time.total) || st.time.total <= 0) {
        if (st.narrationDirect) return;
        get().seekPara(st.chapterId, st.para);
        return;
      }
      const clamped = Math.min(st.time.total, Math.max(0, sec));
      set({ time: { ...st.time, cur: clamped } });
      if (Math.abs(el.currentTime - clamped) > 0.3) el.currentTime = clamped;
    },
  };
});

type PreviewParas = { content: string; paraIdx: number[] };

const previewParas = (data: PreviewParas, para: number) => {
  const segs = splitParagraphs(data.content);
  const idx = data.paraIdx.indexOf(para);
  const at = idx >= 0 ? idx : Math.max(0, para - 1);
  return {
    prev: segs[at - 1]?.text || '',
    cur: segs[at]?.text || '',
    next: segs[at + 1]?.text || '',
  };
};
const syncCurrentText = async () => {
  const st = useAudio.getState();
  if (!st.open || !st.chapterId) return;
  if (st.toneKey.startsWith('abook:')) {
    let at = st.narrationScriptPara >= 0
      ? st.narrationScript.findIndex((p) => p.index === st.narrationScriptPara)
      : -1;
    if (at < 0 && st.narrationScriptPara >= 0) {
      at = st.narrationScript.findIndex((p) => p.idx === st.narrationScriptPara);
    }
    if (at < 0) {
      at = st.narrationScript.findIndex((p) => p.idx === st.para || p.index === st.para);
    }
    if (at < 0 && st.narrationCues.length) {
      const ms = Math.max(0, st.time.cur) * 1000;
      const cue = activeNarrationCue(st.narrationCues, ms);
      if (cue) {
        at = st.narrationScript.findIndex((p) =>
          p.idx === cue.para || p.index === cue.para
          || p.idx === cue.endPara || p.index === cue.endPara);
      }
    }
    if (at < 0 && st.narrationScript.length) {
      const total = st.time.total;
      const ratio = Number.isFinite(total) && total > 0 ? Math.min(1, Math.max(0, st.time.cur / total)) : 0;
      at = Math.min(st.narrationScript.length - 1, Math.floor(ratio * st.narrationScript.length));
    }
    const texts = at >= 0
      ? [
        st.narrationScript[at - 1]?.text || '',
        st.narrationScript[at]?.text || '',
        st.narrationScript[at + 1]?.text || '',
      ]
      : ['', st.narrationTextError || '正在准备主播口播稿…', ''];
    useAudio.setState({ currentText: texts[1], currentTexts: texts });
    return;
  }
  const tk = ++previewToken;

  if (st.para === TITLE_PARA) {
    const title = st.chapterTitle || st.chapters.find((c) => c.id === st.chapterId)?.title || '';
    useAudio.setState({ currentText: title, currentTexts: [title, title, title] });
    return;
  }

  const seg = useReader.getState().segments.find((g) => g.chapter.id === st.chapterId);
  if (seg?.status === 'ready' && seg.content) {
    const paras = previewParas(seg, st.para);
    useAudio.setState({ currentText: paras.cur, currentTexts: [paras.prev, paras.cur, paras.next] });
    return;
  }

  try {
    const data = await loadPreview(st.chapterId);
    if (tk !== previewToken) return;
    const now = useAudio.getState();
    if (!now.open || now.chapterId !== st.chapterId || now.para !== st.para) return;
    const paras = previewParas(data, st.para);
    useAudio.setState({ currentText: paras.cur, currentTexts: [paras.prev, paras.cur, paras.next] });
  } catch {
    if (tk !== previewToken) return;
    const now = useAudio.getState();
    if (now.open && now.chapterId === st.chapterId && now.para === st.para) {
      useAudio.setState({ currentText: '', currentTexts: ['', '', ''] });
    }
  }
};

useAudio.subscribe((s, prev) => {
  if (!s.open) {
    if (s.currentText) useAudio.setState({ currentText: '' });
    return;
  }
  if (
    s.open !== prev.open
    || s.bookId !== prev.bookId
    || s.chapterId !== prev.chapterId
    || s.para !== prev.para
    || s.chapterTitle !== prev.chapterTitle
    || s.toneKey !== prev.toneKey
    || s.audioBookId !== prev.audioBookId
    || s.narrationDirect !== prev.narrationDirect
    || s.narrationScriptPara !== prev.narrationScriptPara
    || s.narrationScript !== prev.narrationScript
    || s.narrationCues !== prev.narrationCues
    || s.narrationTextLoading !== prev.narrationTextLoading
    || s.narrationTextError !== prev.narrationTextError
    || s.narrationTextPending !== prev.narrationTextPending
  ) {
    void syncCurrentText();
  }
});

// audio 元素事件只绑一次
if (!(window as unknown as { __fqAudioBound?: boolean }).__fqAudioBound) {
  (window as unknown as { __fqAudioBound?: boolean }).__fqAudioBound = true;
  el.addEventListener('timeupdate', () => {
    const st = useAudio.getState();
    if (!st.open) return;
    const ms = el.currentTime * 1000;
    const active = queue[queueIndex];
    const clipEndMs = Math.max(0, Number(active?.endMs) || 0);
    if (clipEndMs > 0 && ms >= clipEndMs && endedHandler) {
      const done = endedHandler;
      endedHandler = null;
      el.pause();
      useAudio.getState().saveHistory(true);
      done();
      return;
    }
    const nextTime = { cur: el.currentTime, total: el.duration };
    if (pendingSeekMs >= 0 && ms >= pendingSeekMs) pendingSeekMs = -1;
    let markDrivesPara = false;
    if (st.narrationChapterMarks.length) {
      // 刚换集时还没完成起播定位，先按本段的起播点取章节，避免用 0 秒处（上一章）误切章。
      const markMs = pendingSeekMs >= 0 ? Math.max(ms, pendingSeekMs) : ms;
      const mark = narrationMarkAt(st.narrationChapterMarks, markMs);
      if (mark?.chapterId) {
        // 与本次 chapterPoints 同一章时段落仍交给 points 更新；
        // 播进后面的章（或分集直播没有 chapterPoints）时由 marks 同时驱动章节和段落。
        markDrivesPara = st.narrationDirect || !pointsChapterId || mark.chapterId !== pointsChapterId;
        const chapterChanged = mark.chapterId !== st.chapterId;
        const paraChanged = markDrivesPara && mark.para >= 0 && mark.para !== st.para;
        if (chapterChanged || paraChanged) {
          useAudio.setState({
            chapterId: mark.chapterId,
            ...(mark.para >= 0 ? { para: mark.para } : {}),
          });
        }
      }
    }
    if (st.toneKey.startsWith('abook:') && st.narrationCues.length) {
      const cue = activeNarrationCue(st.narrationCues, ms);
      if (cue) {
        const paragraph = cueParagraph(cue, st.narrationScript);
        const paraIndex = paragraph?.index ?? cue.para;
        if (paraIndex !== st.narrationScriptPara) useAudio.setState({ narrationScriptPara: paraIndex });
      }
    }
    const p = points.find((t) => ms >= t.start && ms < t.end);
    if (!st.narrationDirect && st.narrationManualPara >= 0) {
      const reachedPoint = p?.para === st.narrationManualPara;
      const reachedTime = manualSeekAtMs >= 0 && Math.abs(ms - manualSeekAtMs) <= 600;
      if (reachedPoint || reachedTime) {
        useAudio.setState({
          time: nextTime,
          ...(p ? { para: p.para } : {}),
          narrationManualPara: -1,
        });
      } else {
        useAudio.setState({ time: nextTime });
      }
    } else if (!markDrivesPara && p && p.para !== st.para && !st.narrationDirect) {
      useAudio.setState({ time: nextTime, para: p.para });
    } else {
      useAudio.setState({ time: nextTime });
    }
    useAudio.getState().saveHistory();
  });
  el.addEventListener('playing', () => {
    stopPoll();
    useAudio.setState({ playing: true, loading: false, prep: null });
  });
  el.addEventListener('pause', () => {
    useAudio.setState({ playing: false });
    useAudio.getState().saveHistory(true);
  });
  el.addEventListener('waiting', () => useAudio.setState({ loading: true }));
  el.addEventListener('ended', () => {
    useAudio.getState().saveHistory(true);
    if (endedHandler) endedHandler();
    else if (!useAudio.getState().step(1)) useAudio.setState({ playing: false });
  });
  window.addEventListener('pagehide', () => useAudio.getState().saveHistory(true));
}

const ms = navigator.mediaSession;
ms?.setActionHandler('play', () => useAudio.getState().toggle());
ms?.setActionHandler('pause', () => useAudio.getState().toggle());
ms?.setActionHandler('previoustrack', () => useAudio.getState().step(-1));
ms?.setActionHandler('nexttrack', () => useAudio.getState().step(1));

let lastMeta = '';
useAudio.subscribe((s) => {
  if (!ms || !s.chapterTitle) return;
  const key = `${s.bookTitle}|${s.chapterTitle}`;
  if (key === lastMeta) return;
  lastMeta = key;
  try {
    ms.metadata = new MediaMetadata({ title: s.chapterTitle, artist: s.bookTitle, album: s.bookTitle });
  } catch { /* 没有 MediaMetadata 就算了 */ }
});

// ---- 定时关闭 ----
// 章节模式：从设定那一刻起，每进入新一章计 1 章，到 N 章后暂停；
// 分钟模式：从设定那一刻起计时 N 分钟后暂停。
// 定时器独立于章节/音色/倍速切换（切章不重置），只由 setSleepTimer 显式重设或取消。
let sleepTimerId = 0;
let sleepChaptersPlayed = 0;
let sleepStartMs = 0;

const clearSleepTimer = () => {
  if (sleepTimerId) {
    window.clearInterval(sleepTimerId);
    sleepTimerId = 0;
  }
};

const pauseAndNotify = () => {
  clearSleepTimer();
  sleepChaptersPlayed = 0;
  sleepStartMs = 0;
  token++;
  stopPoll();
  el.onerror = null;
  el.onloadedmetadata = null;
  el.pause();
  el.removeAttribute('src');
  el.load();
  sleepPaused = true;
  useAudio.setState({
    sleepTimer: null,
    playing: false,
    loading: false,
    prep: null,
    error: '',
    time: { cur: 0, total: NaN },
  });
  toastOk('已按计划暂停播放');
};

const onSleepChapter = () => {
  const st = useAudio.getState();
  if (!st.sleepTimer || st.sleepTimer.mode !== 'chapters') return;
  sleepChaptersPlayed += 1;
  if (sleepChaptersPlayed >= st.sleepTimer.n) pauseAndNotify();
};

useAudio.subscribe((s, prev) => {
  if (!s.open || !prev.open) return;
  const changed = s.toneKey.startsWith('abook:')
    ? s.narrationItemId !== prev.narrationItemId
    : s.chapterId !== prev.chapterId;
  if (changed) onSleepChapter();
});

/** 公开入口：设置页/播放栏的 Popover 调它来设定或取消定时。 */
export const applySleepTimer = (t: { mode: 'chapters' | 'minutes'; n: number } | null) => {
  clearSleepTimer();
  sleepPaused = false;
  useAudio.setState({ sleepTimer: t });
  if (!t) return;
  sleepChaptersPlayed = 0;
  sleepStartMs = Date.now();
  if (t.mode === 'minutes') {
    const ms = Math.max(1, t.n) * 60 * 1000;
    sleepTimerId = window.setInterval(() => {
      const st = useAudio.getState();
      if (!st.open || !st.sleepTimer) {
        clearSleepTimer();
        return;
      }
      if (Date.now() - sleepStartMs >= ms) pauseAndNotify();
    }, 1000);
  }
};
