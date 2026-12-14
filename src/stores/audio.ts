import { create } from 'zustand';
import type { AudioTimepoint, AudioTone, Book, Chapter } from '@/types';
import * as api from '@/services/api';
import { peekCatalog } from '@/services/catalog';
import { rememberAudioListen } from '@/services/audioLocal';
import { useReader } from '@/stores/reader';
import { splitParagraphs } from '@/components/Reader/text';
import { humanizeError, toastInfo, toastOk } from '@/utils/toast';

export const TITLE_PARA = 10000;
export const AUDIO_RATES = [0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const TONE_KEY = 'fq-audio-tone';
const RATE_KEY = 'fq-audio-rate';

const loadStr = (key: string) => {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
};
const load = (key: string) => Number(loadStr(key)) || 0;
const keep = (key: string, v: number | string) => {
  try { localStorage.setItem(key, String(v)); } catch { /* 存不了就算了 */ }
};
const toneBookKey = (bookId: string) => `${TONE_KEY}:${bookId}`;
/** 音色按书保存，避免一本真人书的主播 id 串到另一本书。 */
export const savedToneForBook = (bookId: string) => (bookId ? loadStr(toneBookKey(bookId)) : '');

type PrepProgress = { stage: string; percent: number };

interface StartArgs {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  para: number;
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
  toneKey: string;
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
  changeTone: (key: string) => void;
  changeRate: (v: number) => void;
  /** 从正文某段开始/跳转；chapterId 不同就换章 */
  seekPara: (chapterId: string, para: number) => void;
  /** 按播放时间（秒）跳进度；时间轴未就绪时回退到当前段落 */
  seek: (sec: number) => void;
  /** 设定定时关闭；传 null 取消 */
  setSleepTimer: (t: { mode: 'chapters' | 'minutes'; n: number } | null) => void;
  /** 暂停播放（定时关闭等场景用，不切换播放态） */
  pause: () => void;
}

/** 全局唯一的 audio 元素：Reader 卸载了也不销毁 */
const el = new Audio();
let token = 0;
let pollTimer = 0;
let points: AudioTimepoint[] = [];
let backup = '';
let activeBook: Book | null = null;
let activeBookId = '';
let sleepPaused = false;
const shelfJobs = new Map<string, Promise<Book | null>>();

/**
 * 听书起播时把书补进书架。动态 import bookshelf，避免 audio <-> bookshelf 的循环依赖。
 * 失败不阻断播放；已有书籍对象时不再多拉一次详情。
 */
function ensureAudioShelf(bookId: string): Promise<Book | null> {
  const cached = peekCatalog(bookId)?.book;
  if (cached && activeBookId === bookId) activeBook = { ...cached, audio: true };
  const running = shelfJobs.get(bookId);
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
      if (!useBookshelf.getState().isInShelf(bookId)) {
        try {
          await useBookshelf.getState().add(book);
        } catch (err) {
          console.warn('听书自动加入书架失败', err);
        }
      }
      return book;
    } catch (err) {
      console.warn('听书自动加入书架失败', err);
      return null;
    }
  })();
  shelfJobs.set(bookId, job);
  void job.finally(() => shelfJobs.delete(bookId));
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
    rememberAudioListen({
      bookId,
      bookTitle: st.bookTitle,
      chapterId: chId,
      chapterTitle,
      chapterIndex: index,
      chapters: total,
      book: activeBook?.id === bookId ? activeBook : null,
    });
    if (index < 0) return;

    await ensureAudioShelf(bookId);
    if (tk !== token || get().bookId !== bookId) return;
    const progress = total > 0 ? Math.min(1, (index + 1) / total) : 0;
    const { useBookshelf } = await import('@/stores/bookshelf');
    void useBookshelf
      .getState()
      .updateProgress(bookId, chId, chapterTitle, index, total)
      .catch(() => undefined);
    // updateProgress 内部也会同步云端；这里再直连一次，兼顾书架尚未载入的情况。
    void api.updateCloudProgress(bookId, chId, index, progress).catch(() => undefined);
  };

  const playChapter = async (
    chId: string, para: number, tone: string, allowFallback = true, tried: string[] = [],
  ) => {
    const tk = ++token;
    sleepPaused = false;
    el.pause();
    stopPoll();
    points = [];
    backup = '';
    const chapter = chapterOf(chId);
    set({
      chapterId: chId,
      chapterTitle: chapter?.title || '',
      para,
      loading: true,
      error: '',
      prep: null,
      time: { cur: 0, total: NaN },
    });
    const fallbackToTts = () => {
      if (!allowFallback || !tone.startsWith('abook:') || tk !== token) return false;
      const tts = get().tones.find((t) => t.kind === 'tts' && !tried.includes(t.key));
      if (!tts) return false;
      set({ toneKey: tts.key, fallbackFrom: tone });
      toastInfo('主播音轨不可用，已切换为 AI 音色');
      void playChapter(chId, para, tts.key, false, [...tried, tts.key]);
      return true;
    };
    try {
      const info = tone.startsWith('abook:')
        ? await api.audioNarration(get().bookId, chId, tone.slice(6) || get().audioBookId)
        : await Promise.all([
          api.audioPlayInfo(chId, Number(tone)),
          api.audioTimepoints(get().bookId, chId, Number(tone)).catch(() => [] as AudioTimepoint[]),
        ]).then(([i, pts]) => ({ ...i, points: pts }));
      if (tk !== token) return;
      const url = (info as { proxyUrl?: string }).proxyUrl || info.url;
      backup = info.backupUrl;
      if (!tone.startsWith('abook:')) pollProgress(tk, chId, tone);
      points = info.points || [];
      const from = para > 0
        ? points.find((p) => p.para !== TITLE_PARA && p.para >= para)
        : undefined;
      el.onerror = () => {
        if (tk !== token) return;
        if (!tone.startsWith('abook:') && backup) {
          el.src = backup;
          backup = '';
          el.play().catch(() => {});
        } else if (fallbackToTts()) {
          return;
        } else {
          stopPoll();
          set({ loading: false, playing: false, error: '音频加载失败' });
        }
      };
      el.onloadedmetadata = () => {
        if (from && tk === token) el.currentTime = from.start / 1000;
        el.onloadedmetadata = null;
      };
      el.src = url;
      el.playbackRate = get().rate;
      await el.play();
      if (tk === token) void syncProgress(tk, chId).catch(() => undefined);
    } catch (e) {
      if (tk !== token) return;
      if (fallbackToTts()) return;
      stopPoll();
      set({ loading: false, playing: false });
      if (e instanceof DOMException && (e.name === 'AbortError' || e.name === 'NotSupportedError')) return;
      set({ error: humanizeError(e, '播放失败') });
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
    toneKey: '',
    fallbackFrom: '',
    rate: AUDIO_RATES.includes(load(RATE_KEY)) ? load(RATE_KEY) : 1,
    playing: false,
    loading: false,
    time: { cur: 0, total: NaN },
    error: '',
    prep: null,
    sleepTimer: null,

    start: async ({ bookId, bookTitle, chapterId, para }) => {
      const chapters = useReader.getState().chapters;
      activeBookId = bookId;
      const cachedBook = peekCatalog(bookId)?.book;
      const knownBook = cachedBook || (activeBook?.id === bookId ? activeBook : null);
      activeBook = knownBook ? { ...knownBook, audio: true } : null;
      void ensureAudioShelf(bookId);
      // 已经在听另一本书时切过来：音色列表要按新书重新拉，不能沿用旧书的 key
      const freshBook = get().open && get().bookId !== bookId;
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
        tones: freshBook ? [] : get().tones,
        toneKey: freshBook ? '' : get().toneKey,
        fallbackFrom: '',
        error: '',
      });
      try {
        const list = await api.audioTones(get().audioBookId || bookId);
        if (get().bookId !== bookId || !get().open) return;
        set({ tones: list });
        if (!list.length) {
          set({ loading: false, error: '这本书暂不支持听书' });
          return;
        }
        const saved = savedToneForBook(bookId);
        const tone = list.find((t) => t.key === saved) || list.find((t) => t.kind === 'tts') || list[0];
        set({ toneKey: tone.key });
        await playChapter(chapterId, para, tone.key);
      } catch (e) {
        if (get().bookId !== bookId) return;
        set({ tones: [], loading: false, error: humanizeError(e, '获取音色失败') });
      }
    },

    close: () => {
      token++;
      previewToken++;
      activeBookId = '';
      activeBook = null;
      sleepPaused = false;
      clearSleepTimer();
      stopPoll();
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
        toneKey: '',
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
        playChapter(get().chapterId, get().para, get().toneKey);
      } else if (el.paused) {
        clearSleepTimer();
        useAudio.setState({ sleepTimer: null });
        el.play().catch(() => useAudio.setState({ playing: false, loading: false }));
      } else {
        el.pause();
      }
    },

    step: (delta) => {
      const { chapters, chapterId, toneKey } = get();
      const i = chapters.findIndex((c) => c.id === chapterId);
      const next = chapters[i + delta];
      if (!next) return false;
      playChapter(next.id, 0, toneKey);
      return true;
    },

    changeTone: (key) => {
      set({ toneKey: key, fallbackFrom: '' });
      keep(toneBookKey(get().bookId), key);
      playChapter(get().chapterId, get().para, key);
    },

    changeRate: (v) => {
      set({ rate: v });
      keep(RATE_KEY, v);
      el.playbackRate = v;
    },
    pause: () => el.pause(),
    // 实际启动/取消定时器（模块级函数见文件末尾）
    setSleepTimer: (t) => applySleepTimer(t),

    seekPara: (chapterId, para) => {
      const st = get();
      if (!st.open) return;
      if (chapterId !== st.chapterId) {
        playChapter(chapterId, para, st.toneKey);
        return;
      }
      const p = para > 0
        ? points.find((t) => t.para !== TITLE_PARA && t.para >= para)
        : undefined;
      set({ para });
      if (p) el.currentTime = p.start / 1000;
      else playChapter(chapterId, para, st.toneKey);
    },

    /** 按时间秒跳进度；时间轴未就绪时回退到段落 */
    seek: (sec: number) => {
      const st = get();
      if (!st.open) return;
      if (!isFinite(st.time.total) || st.time.total <= 0) {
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
    const nextTime = { cur: el.currentTime, total: el.duration };
    const p = points.find((t) => ms >= t.start && ms < t.end);
    if (p && p.para !== st.para) useAudio.setState({ time: nextTime, para: p.para });
    else useAudio.setState({ time: nextTime });
  });
  el.addEventListener('playing', () => {
    stopPoll();
    useAudio.setState({ playing: true, loading: false, prep: null });
  });
  el.addEventListener('pause', () => useAudio.setState({ playing: false }));
  el.addEventListener('waiting', () => useAudio.setState({ loading: true }));
  el.addEventListener('ended', () => {
    if (!useAudio.getState().step(1)) useAudio.setState({ playing: false });
  });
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
  if (s.open && prev.open && s.chapterId !== prev.chapterId) onSleepChapter();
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
