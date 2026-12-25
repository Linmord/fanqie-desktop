import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ReloadOutlined, SearchOutlined, SyncOutlined } from '@ant-design/icons';
import { App as AntApp, Checkbox, Dropdown, Popconfirm, type MenuProps } from 'antd';
import { useBookshelf } from '@/stores/bookshelf';
import { isDramaJobActive, useDramaDownloads } from '@/stores/dramaDownloads';
import { useAudioDownloads } from '@/stores/audioDownloads';
import { useShelfGroups } from '@/stores/shelfGroups';
import { useAccount } from '@/stores/account';
import { useReader } from '@/stores/reader';
import { useAudio } from '@/stores/audio';
import * as api from '@/services/api';
import {
  audioRecordCacheIDs, forgetAudioDownloads, mergeLocalAudioHistory, readLocalAudioHistory,
  syncAudioCacheSet, type LocalAudioRecord,
} from '@/services/audioLocal';
import {
  importCloudDramaProgress, mergeLocalDramaHistory, readLocalDramaHistory, type LocalDramaRecord,
} from '@/services/dramaLocal';
import { readHistoryCache, writeHistoryCache } from '@/services/historyCache';
import { shelfChapterProgress, shelfHasUpdate, shelfUpdatedBookIds } from '@/services/bookshelfProgress';
import { offlineDramaPath } from '@/services/dramaOfflinePlay';
import InlineLoading from '@/components/InlineLoading';
import ProgressBar from '@/components/ProgressBar';
import BookBadges from '@/components/BookBadges';
import { humanizeError } from '@/utils/toast';
import { imageSrc } from '@/utils/image';
import type { Book, BookshelfItem, OfflineItem } from '@/types';
import GroupBar, { UNGROUPED, UPDATED, useNamePrompt } from './GroupBar';
import KindBar from './KindBar';
import { bookKind, countKinds, offlineKind, parseKind } from './kinds';

type Tab = 'shelf' | 'history' | 'offline';

// 估算一次全量同步的耗时，用来推动进度条
const ESTIMATED_SYNC_MS = 3500;

// 统一走 humanizeError：不把接口地址和 tcp 细节甩给用户
const errText = (e: unknown) => humanizeError(e, '操作失败');

/** 2026-11-29T18:29:14Z → 今天 18:29 / 昨天 18:29 / 11-27 18:29 / 2025-11-27 */
function whenText(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm}`;
  const y = new Date(now.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function historyProgressText(item: BookshelfItem): string {
  const kind = bookKind(item.book);
  if (!item.lastReadChapterTitle) return kind === 'audio' ? '开始收听' : '书封页';
  if (kind === 'audio') return `听到：${item.lastReadChapterTitle}`;
  if (kind === 'comic' || kind === 'drama') return `看到：${item.lastReadChapterTitle}`;
  return `读到：${item.lastReadChapterTitle}`;
}

function chapterProgressText(item: BookshelfItem): string {
  return shelfChapterProgress(item, bookKind(item.book)) || '';
}

function updateBadge(item: BookshelfItem) {
  if (!shelfHasUpdate(item)) return null;
  const progress = chapterProgressText(item);
  return (
    <span className="update-badge" title={progress ? `${progress} · 有新章节` : '有新章节'}>
      更新
    </span>
  );
}

function sizeText(bytes?: number): string {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.max(1, Math.round(n / 1024 ** 2))} MB`;
}

export default function Bookshelf() {
  const { message } = AntApp.useApp();
  const { items, loading, syncing, load, sync, remove } = useBookshelf();
  const { user, currentAccountId, openLogin } = useAccount();
  const accountScope = currentAccountId || user?.id || 'guest';
  const dramaJobs = useDramaDownloads((s) => s.jobs);
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  // 选项卡放在 URL 里，刷新和分享都能停在同一个位置
  const rawTab = params.get('tab');
  const tab: Tab = rawTab === 'history' ? 'history' : rawTab === 'offline' ? 'offline' : 'shelf';

  const [hist, setHist] = useState<BookshelfItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histErr, setHistErr] = useState('');
  const [, setHistReady] = useState(false);
  // 已拉到 / 总量，同步时先把进度摆出来，别让人对着空白干等
  const [histProgress, setHistProgress] = useState<[number, number]>([0, 0]);
  // 刚同步过的 60 秒内来回切选项卡不再重拉（历史 507 本要好几秒）
  const histFreshAt = useRef(0);
  const activeHistoryScope = useRef(accountScope);
  const shelfFreshAt = useRef(0);
  // 哪些书已经下到本地，卡片右上角挂个角标
  const [offlineMap, setOfflineMap] = useState<Record<string, OfflineItem>>({});
  // 离线选项卡里的原始列表（要按下载时间排序、要能删）
  const [offlineItems, setOfflineItems] = useState<OfflineItem[]>([]);
  const [offlineLoaded, setOfflineLoaded] = useState(false);
  // 断网时离线卡片的封面还是远程地址，加载失败就换成书名首字，
  // 否则整页离线段全是白框，看着像没下完
  const [coverErr, setCoverErr] = useState<Record<string, boolean>>({});
  const [localAudio, setLocalAudio] = useState<LocalAudioRecord[]>(readLocalAudioHistory);
  const audioJobs = useAudioDownloads((s) => s.jobs);
  const [localDrama, setLocalDrama] = useState<LocalDramaRecord[]>(readLocalDramaHistory);
  const [audioStarting, setAudioStarting] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [offlineSelectMode, setOfflineSelectMode] = useState(false);
  const [offlineSelected, setOfflineSelected] = useState<Set<string>>(new Set());
  const [offlineDeleting, setOfflineDeleting] = useState(false);
  const [shelfSelectMode, setShelfSelectMode] = useState(false);
  const [shelfSelected, setShelfSelected] = useState<Set<string>>(new Set());
  const [shelfDeleting, setShelfDeleting] = useState(false);
  const [shelfProgress, setShelfProgress] = useState<{ done: number; total: number } | null>(null);
  const [offlineProgress, setOfflineProgress] = useState<{ done: number; total: number } | null>(null);
  const [shelfAbortRequested, setShelfAbortRequested] = useState(false);
  const [offlineAbortRequested, setOfflineAbortRequested] = useState(false);
  const shelfAbortRef = useRef(false);
  const offlineAbortRef = useRef(false);
  const longPressTimer = useRef<number | null>(null);
  const longPressResetTimer = useRef<number | null>(null);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressFired = useRef(false);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (tab === 'history' || tab === 'offline') setLocalAudio(readLocalAudioHistory());
    if (tab === 'history') setLocalDrama(readLocalDramaHistory());
    if (tab !== 'offline') {
      setOfflineSelectMode(false);
      setOfflineSelected(new Set());
    }
    if (tab !== 'shelf') {
      setShelfSelectMode(false);
      setShelfSelected(new Set());
    }
  }, [tab, accountScope]);

  useEffect(() => {
    if (tab === 'offline') setLocalAudio(readLocalAudioHistory());
  }, [tab, audioJobs]);

  const cancelLongPress = useCallback(() => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    longPressOrigin.current = null;
  }, []);

  useEffect(() => () => {
    cancelLongPress();
    if (longPressResetTimer.current !== null) {
      window.clearTimeout(longPressResetTimer.current);
      longPressResetTimer.current = null;
    }
  }, [cancelLongPress]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (shelfSelectMode) {
        setShelfSelectMode(false);
        setShelfSelected(new Set());
      }
      if (offlineSelectMode) {
        setOfflineSelectMode(false);
        setOfflineSelected(new Set());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shelfSelectMode, offlineSelectMode]);

  const startLongPress = (event: ReactPointerEvent<HTMLElement>, action: () => void) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    cancelLongPress();
    longPressOrigin.current = { x: event.clientX, y: event.clientY };
    longPressTimer.current = window.setTimeout(() => {
      longPressTimer.current = null;
      longPressOrigin.current = null;
      longPressFired.current = true;
      action();
      if (longPressResetTimer.current !== null) window.clearTimeout(longPressResetTimer.current);
      longPressResetTimer.current = window.setTimeout(() => {
        longPressFired.current = false;
        longPressResetTimer.current = null;
      }, 700);
    }, 480);
  };

  const moveLongPress = (event: ReactPointerEvent<HTMLElement>) => {
    const origin = longPressOrigin.current;
    if (!origin) return;
    if (Math.abs(event.clientX - origin.x) > 10 || Math.abs(event.clientY - origin.y) > 10) {
      cancelLongPress();
    }
  };

  const endLongPress = () => {
    cancelLongPress();
  };

  const consumeLongPressClick = () => {
    if (!longPressFired.current) return false;
    longPressFired.current = false;
    if (longPressResetTimer.current !== null) {
      window.clearTimeout(longPressResetTimer.current);
      longPressResetTimer.current = null;
    }
    return true;
  };

  const longPressHandlers = (action: () => void, disabled = false) => (
    disabled ? {} : {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => startLongPress(event, action),
      onPointerMove: moveLongPress,
      onPointerUp: endLongPress,
      onPointerCancel: endLongPress,
      onPointerLeave: endLongPress,
    }
  );

  // ---- 书架分组 ----
  const shelfGroups = useShelfGroups();
  const [askName, nameModal] = useNamePrompt();
  useEffect(() => {
    useShelfGroups.getState().load().catch(() => undefined);
  }, []);
  const updatedIds = useMemo(
    () => shelfUpdatedBookIds(items),
    [items],
  );
  // 选中的分组也放在 URL 里；分组被删了就回到「全部」
  const groupParam = params.get('group') ?? '';
  const group = groupParam === UNGROUPED
    || (groupParam === UPDATED && updatedIds.size > 0)
    || shelfGroups.groups.some((g) => g.id === groupParam)
    ? groupParam
    : '';
  const kind = parseKind(params.get('type'));
  // 选项卡 / 分组 / 分类都写在 URL 里，互相切换时只保留一个筛选条件
  const applyParams = (nextTab: Tab, nextGroup: string, nextKind: string) => {
    const obj: Record<string, string> = {};
    if (nextTab !== 'shelf') obj.tab = nextTab;
    if (nextGroup) obj.group = nextGroup;
    if (nextKind) obj.type = nextKind;
    setParams(obj, { replace: true });
  };
  const setTab = (next: Tab) => applyParams(next, group, kind);
  const setGroup = (next: string) => applyParams(tab, next, '');
  const setKind = (next: string) => applyParams(tab, '', next);
  const shown = kind
    ? items.filter((i) => bookKind(i.book) === kind)
    : group === UPDATED
      ? items.filter((i) => updatedIds.has(i.book.id))
      : group
        ? items.filter((i) => (shelfGroups.books[i.book.id] || UNGROUPED) === group)
        : items;
  const histAll = useMemo(
    () => mergeLocalDramaHistory(
      mergeLocalAudioHistory(
        hist,
        localAudio.filter((record) => !!record.listenedAt || !!record.chapterId || !!record.episodeTitle),
      ),
      localDrama,
    ),
    [hist, localAudio, localDrama],
  );
  const audioOffline = useMemo(
    () => localAudio.filter((record) => audioRecordCacheIDs(record).length > 0),
    [localAudio],
  );
  const offlineTotal = offlineItems.length + audioOffline.length;
  const shelfKindCounts = countKinds(items, (i) => bookKind(i.book));
  const histKindCounts = countKinds(histAll, (i) => bookKind(i.book));
  const offlineKindCounts = countKinds(offlineItems, offlineKind);
  offlineKindCounts.audio += audioOffline.length;
  const keyword = query.trim().toLowerCase();
  const hit = (...fields: Array<string | undefined>) => !keyword
    || fields.some((field) => (field || '').toLowerCase().includes(keyword));
  const shelfShown = shown.filter((i) => hit(i.book.title, i.book.author));
  // 分类筛选后的列表：标题上的总数仍按全量算，只有卡片按分类过滤
  const histShown = (kind ? histAll.filter((i) => bookKind(i.book) === kind) : histAll)
    .filter((i) => hit(i.book.title, i.book.author));
  const offlineShown = (kind ? offlineItems.filter((i) => offlineKind(i) === kind) : offlineItems)
    .filter((i) => hit(i.title));
  const dramaOfflineShown = offlineShown.filter((it) => it.drama);
  const textOfflineShown = offlineShown.filter((it) => !it.drama);
  const audioOfflineShown = (!kind || kind === 'audio')
    ? audioOffline.filter((record) => hit(record.book.title, record.book.author))
    : [];
  const dramaBusy = Object.values(dramaJobs).some(isDramaJobActive);

  // 书籍卡片的右键菜单：移到分组、移出书架
  const cardMenu = (bookId: string): MenuProps => {
    const current = shelfGroups.books[bookId] || '';
    return {
      items: [
        {
          key: 'move',
          label: '移到分组',
          children: [
            ...shelfGroups.groups.map((g) => ({ key: `g:${g.id}`, label: g.name, disabled: current === g.id })),
            { key: 'g:', label: '未分组', disabled: !current },
            { type: 'divider' as const },
            { key: 'new', label: '新建分组…' },
          ],
        },
        { key: 'remove', label: '移出书架', danger: true },
      ],
      onClick: ({ key }) => {
        if (key.startsWith('g:')) shelfGroups.move(bookId, key.slice(2));
        else if (key === 'new') askName('新建分组', '', async (name) => shelfGroups.move(bookId, await shelfGroups.create(name)));
        else void remove(bookId);
      },
    };
  };

  // 有书在下载时每 3 秒刷一次状态，全下完就停
  useEffect(() => {
    if (!api.canOffline) return;
    let alive = true;
    let timer = 0;
    let enrichmentSeen = false;
    let settleRefreshes = 0;
    const tick = async () => {
      try {
        const list = await api.offlineList();
        if (!alive) return;
        const map: Record<string, OfflineItem> = {};
        list.forEach((it) => {
          map[it.bookId] = it;
        });
        setOfflineMap(map);
        setOfflineItems(list);
        setOfflineLoaded(true);

        let enriching = false;
        try {
          enriching = await api.dramaEnriching();
        } catch {
          /* 旧服务端没有补全状态接口，不影响普通离线下载轮询 */
        }
        if (!alive) return;
        if (enriching) {
          // 后台还在逐部补全，完成后额外多拉两次，盖住「刚补完但这次列表读早了」的竞态。
          enrichmentSeen = true;
          settleRefreshes = 2;
          timer = window.setTimeout(tick, 1200);
          return;
        }
        if (enrichmentSeen && settleRefreshes > 0) {
          settleRefreshes -= 1;
          timer = window.setTimeout(tick, 700);
          return;
        }
        const busy = list.some((it) => it.state === 'downloading') || dramaBusy;
        if (alive && busy) timer = window.setTimeout(tick, 3000);
      } catch {
        /* 拿不到就不显示角标 */
      }
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [dramaBusy, tab]);

  // 进页面先用本地缓存顶上，避免每次刷新都空白等三五秒
  useEffect(() => {
    activeHistoryScope.current = accountScope;
    const { items: cached, at } = readHistoryCache(accountScope);
    setHist(cached);
    setHistReady(cached.length > 0);
    setHistProgress([cached.length, cached.length]);
    setHistLoading(false);
    setHistErr('');
    histFreshAt.current = at || 0;
  }, [accountScope]);

  // 当前条数放进 ref，syncHistory 就不必依赖 hist.length（否则回调每次变，切选项卡的 effect 会反复触发）
  const histCountRef = useRef(0);
  useEffect(() => {
    histCountRef.current = hist.length;
  }, [hist.length]);

  const syncHistory = useCallback((force = false) => {
    const scope = accountScope;
    // 登录态还没恢复时什么都不做：这时清空会把刚读出来的缓存抹掉，表现为刷新后白屏
    if (!user) return;
    if (!force && histFreshAt.current && Date.now() - histFreshAt.current < 60000) return;
    setHistLoading(true);
    setHistErr('');
    // 后端一次返回全部（500 多本要好几秒），拿不到真实分段：按上次的条数估一个进度，拉到就填满
    const total = histCountRef.current;
    const startedAt = Date.now();
    setHistProgress([0, total]);
    const timer = window.setInterval(() => {
      if (activeHistoryScope.current !== scope) return;
      if (!total) return;
      const ratio = Math.min(0.94, (Date.now() - startedAt) / ESTIMATED_SYNC_MS);
      setHistProgress([Math.round(total * ratio), total]);
    }, 120);
    api
      .history()
      .then((list) => {
        if (activeHistoryScope.current !== scope) return;
        setHist(list);
        setLocalDrama(importCloudDramaProgress(list));
        setHistReady(true);
        setHistProgress([list.length, list.length]);
        histFreshAt.current = Date.now();
        writeHistoryCache(list, scope);
      })
      .catch((e) => {
        if (activeHistoryScope.current === scope) setHistErr(errText(e));
      })
      .finally(() => {
        window.clearInterval(timer);
        if (activeHistoryScope.current === scope) setHistLoading(false);
      });
  }, [user, accountScope]);

  // 首次进入由 load() 负责拉书架（内部已含云同步）；直接落在历史页时要自己拉一次
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      if (tab === 'history') syncHistory();
      return;
    }
    // 换选项卡时自动同步一次：书架同步云端，历史重拉阅读记录
    if (tab === 'history') {
      syncHistory();
    } else if (user && (!shelfFreshAt.current || Date.now() - shelfFreshAt.current > 60000)) {
      shelfFreshAt.current = Date.now();
      sync();
    }
  }, [tab, user, sync, syncHistory]);

  // 离线卡片的进度文案：本地已有多少章 / 全书多少章，漫画再加一句图进度
  const offlineProgressText = (it: OfflineItem) => {
    const chapters = it.chapters || it.total;
    const cached = it.cached ?? it.done;
    const base = it.drama
      ? `已缓存 ${cached} / ${chapters} 集`
      : `已缓存 ${cached} / ${chapters} 章`;
    if (it.drama) {
      const size = sizeText(it.bytes);
      return size ? `${base} · ${size}` : base;
    }
    if (it.comic && (it.images || 0) > 0) {
      return `${base} · 图 ${it.imagesDone || 0}/${it.images}`;
    }
    return base;
  };

  const offlineProgressValue = (it: OfflineItem) => {
    const chapters = it.chapters || it.total;
    if (!chapters) return undefined;
    return Math.min(1, Math.max(0, (it.cached ?? it.done) / chapters));
  };

  const openBook = (book: Book, chapterId?: string) => {
    if (book.drama && book.seriesId) {
      nav(`/drama/${book.seriesId}`);
      return;
    }
    // 书架里的听书书（book.audio）也走「进正文并自动起播」：不等待接口，直接进正文
    if (book.audio) {
      const textId = book.novelId && book.novelId !== book.id ? book.novelId : book.id;
      const ch = chapterId && textId === book.id ? `/${chapterId}` : '';
      nav(`/reader/${textId}${ch}?listen=1`);
      return;
    }
    nav(chapterId ? `/reader/${book.id}/${chapterId}` : `/book/${book.id}`);
  };

  // 听书缓存没有单独的目录接口统计，只能从实际播放过的本地记录里取章节
  const continueAudio = async (record: LocalAudioRecord) => {
    const bookId = record.book.id;
    const episodeIds = record.abookId ? (record.episodeCache?.[record.abookId] || []) : [];
    const episodeMode = !!record.abookId && episodeIds.length > 0;
    const cachedAiIds = record.toneKey
      ? (record.chapterCache?.[record.toneKey] || [])
      : record.cachedChapterIds;
    const targetChapterId = record.chapterId && cachedAiIds.includes(record.chapterId)
      ? record.chapterId
      : cachedAiIds[0] || record.chapterId;
    const targetEpisodeId = record.episodeId && episodeIds.includes(record.episodeId)
      ? record.episodeId
      : episodeIds[0] || record.episodeId;
    if (audioStarting[bookId]) return;
    setAudioStarting((map) => ({ ...map, [bookId]: true }));
    nav(!episodeMode && targetChapterId
      ? `/reader/${bookId}/${targetChapterId}`
      : `/reader/${bookId}`);
    try {
      await useReader.getState().loadChapters(bookId);
      const reader = useReader.getState();
      if (reader.bookId !== bookId || reader.chapters.length === 0) {
        throw new Error(reader.loadError || '章节列表还未准备好');
      }
      const index = Math.min(Math.max(0, record.chapterIndex), reader.chapters.length - 1);
      const cachedChapter = episodeMode ? undefined : cachedAiIds.find((id) => reader.chapters.some((c) => c.id === id));
      const chapter = reader.chapters.find((c) => c.id === targetChapterId)
        || reader.chapters.find((c) => c.id === cachedChapter)
        || (episodeMode ? reader.chapters[0] : reader.chapters[index]);
      if (!chapter) throw new Error('这本书暂时没有可播放的章节');

      const audio = useAudio.getState();
      if (audio.open && audio.bookId === bookId && audio.chapterId === chapter.id) {
        if (!audio.playing && !audio.loading) audio.toggle();
        return;
      }
      await audio.start({
        bookId,
        bookTitle: record.book.title,
        chapterId: chapter.id,
        para: 0,
        toneKey: record.toneKey,
        episodeId: episodeMode ? targetEpisodeId : undefined,
      });
    } catch {
      nav(`/book/${bookId}`);
    } finally {
      setAudioStarting((map) => ({ ...map, [bookId]: false }));
    }
  };

  useEffect(() => {
    if (tab !== 'offline' || !api.canAudioCache) return;
    const jobs = Object.values(useAudioDownloads.getState().jobs).filter((job) => (
      job.scope === 'episodes' || (!job.scope && job.toneKey.startsWith('abook:'))
    ));
    let alive = true;
    void (async () => {
      // 有声目录要联网，单次超时 60s。串行 await 会把离线书架卡成 N 倍超时，
      // 这里先并发取完再逐个落盘（syncAudioCacheSet 是整份读改写，不能并发写）。
      const catalogs = await Promise.all(jobs.map(async (job) => {
        if (!job.abookId) return [] as string[];
        return api.narrationCatalog(job.abookId)
          .then((list) => list.map((episode) => episode.id))
          .catch(() => [] as string[]);
      }));
      if (!alive) return;
      for (const [jobIndex, job] of jobs.entries()) {
        try {
          const known = readLocalAudioHistory().find((record) => record.book.id === job.bookId);
          // 任务里只有本次选的那一段分集，只拿它复核会把别处已缓存的分集判成不存在，
          // 于是「已缓存 100 集」被覆盖成任务里的 51 集。这里改用有声目录全集，
          // 断网拿不到目录时退回「本次任务 ∪ 本地已知」，至少不再缩小范围。
          const catalogIds = catalogs[jobIndex];
          const scope = [...new Set([
            ...catalogIds,
            ...(job.chapters.map((chapter) => chapter.id)),
            ...(known?.episodeCache?.[job.abookId] || []),
          ])].filter((id) => !!id);
          if (!scope.length) continue;
          const stats = await api.audioCacheStats(job.bookId, scope, '0', 'episodes');
          if (!alive) return;
          const ids = stats.items.filter((item) => item.exists).map((item) => item.chapterId);
          syncAudioCacheSet({
            bookId: job.bookId,
            bookTitle: job.bookTitle,
            chapterIds: ids,
            scope: 'episodes',
            cacheKey: job.abookId,
            toneKey: job.toneKey,
            toneLabel: job.toneLabel,
            book: { id: job.bookId, title: job.bookTitle, cover: job.cover, audio: true },
            episodeTotal: catalogIds.length || job.chapterCount || stats.total,
          });
        } catch {
          /* 单个历史任务无法核对时保留原记录 */
        }
      }
      if (alive && jobs.length) setLocalAudio(readLocalAudioHistory());
    })();
    return () => { alive = false; };
  }, [tab]);

  // 书架/历史/离线共用的类型角标，样式与全局搜索卡保持一致
  const bookBadges = (book: Pick<Book, 'audio' | 'comic' | 'comicLayout' | 'drama'>) => <BookBadges book={book} />;

  // 卡片右上角的离线角标：下载中显示百分比，下完显示「离线」
  const offlineBadge = (bookId: string) => {
    const job = dramaJobs[bookId];
    if (isDramaJobActive(job)) {
      return <span className="offline-badge downloading">{job?.overall || 0}%</span>;
    }
    const it = offlineMap[bookId];
    if (!it) return null;
    if (it.state === 'downloading') {
      return <span className="offline-badge downloading">{it.percent}%</span>;
    }
    if (it.state === 'done') return <span className="offline-badge">离线</span>;
    return null;
  };

  const visibleShelfIDs = shelfShown.map((item) => item.book.id);
  const allShelfVisibleSelected = visibleShelfIDs.length > 0
    && visibleShelfIDs.every((id) => shelfSelected.has(id));
  const selectedShelfCount = [...shelfSelected]
    .filter((id) => items.some((item) => item.book.id === id)).length;

  const toggleShelfSelected = (bookId: string, checked?: boolean) => {
    setShelfSelected((current) => {
      const next = new Set(current);
      const shouldSelect = checked ?? !next.has(bookId);
      if (shouldSelect) next.add(bookId);
      else next.delete(bookId);
      return next;
    });
  };

  const enterShelfSelect = (bookId: string) => {
    setShelfSelectMode(true);
    setShelfSelected(new Set([bookId]));
  };

  const exitShelfSelect = () => {
    setShelfSelectMode(false);
    setShelfSelected(new Set());
  };

  const removeShelfSelected = async () => {
    const ids = [...shelfSelected].filter((id) => items.some((item) => item.book.id === id));
    if (!ids.length) return;
    shelfAbortRef.current = false;
    setShelfAbortRequested(false);
    setShelfDeleting(true);
    setShelfProgress({ done: 0, total: ids.length });
    let removed = 0;
    let failed = 0;
    let processed = 0;
    const remaining: string[] = [];
    for (let i = 0; i < ids.length; i += 1) {
      if (shelfAbortRef.current) {
        remaining.push(...ids.slice(i));
        break;
      }
      const id = ids[i];
      try {
        const ok = await remove(id);
        if (ok) {
          removed += 1;
        } else {
          failed += 1;
          remaining.push(id);
        }
      } catch {
        failed += 1;
        remaining.push(id);
      }
      processed += 1;
      setShelfProgress({ done: processed, total: ids.length });
    }
    setShelfDeleting(false);
    setShelfProgress(null);
    setShelfAbortRequested(false);
    const aborted = shelfAbortRef.current && processed < ids.length;
    shelfAbortRef.current = false;
    if (aborted || failed) {
      setShelfSelected(new Set(remaining));
      if (aborted) {
        message.info(`已中止：移除了 ${removed} 本，剩余 ${remaining.length} 本保留在书架`);
      } else {
        message.error(`${failed} 本没能取消收藏，请重试`);
      }
      return;
    }
    setShelfSelected(new Set());
    setShelfSelectMode(false);
    message.success(`已取消收藏 ${removed} 本`);
  };

  const shelfHeader = (
    <div className="shelf-header">
      <h1 className="page-title">我的书架</h1>
      {user ? (
        <button
          className="shelf-sync"
          onClick={() => {
            shelfFreshAt.current = Date.now();
            sync();
          }}
          disabled={syncing}
        >
          {syncing ? <InlineLoading inline text="同步中…" /> : <SyncOutlined />}
          {!syncing && '已与番茄账号同步'}
        </button>
      ) : (
        <button className="shelf-sync" onClick={openLogin}>
          登录后与番茄小说 App 同步书架
        </button>
      )}
    </div>
  );

  // 同步中不再摆下方那条大长条：进度直接进右上角按钮里（和检查更新同一套转圈），
  // 只有确实有数字时才在按钮里补一句「71 / 509」。
  const histProgressText = (() => {
    if (!histLoading) return '';
    const [done, total] = histProgress;
    return total > 0 ? `${done} / ${total}` : '';
  })();

  const historyHeader = (
    <div className="shelf-header">
      <h1 className="page-title">历史阅读</h1>
      {user ? (
        <button className="shelf-sync" onClick={() => syncHistory(true)} disabled={histLoading}>
          {histLoading ? (
            <InlineLoading inline text="同步中…" extra={histProgressText || undefined} />
          ) : (
            <>
              <ReloadOutlined />
              重新同步
            </>
          )}
        </button>
      ) : (
        <button className="shelf-sync" onClick={openLogin}>
          登录后可同步更多历史
        </button>
      )}
    </div>
  );


  // 没有缓存的首次加载：摆几个骨架卡片，比只写「加载中…」更像在干活
  const histSkeleton = (
    <div className="book-grid">
      {Array.from({ length: 12 }).map((_, i) => (
        <div className="book-card skeleton-card" key={i} style={{ animationDelay: `${i * 60}ms` }}>
          <div className="skeleton-cover" />
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </div>
      ))}
    </div>
  );

  const tabs = (
    <div className="category-tabs shelf-tabs">
      <button
        className={`category-tab${tab === 'shelf' ? ' active' : ''}`}
        onClick={() => setTab('shelf')}
      >
        书架{items.length > 0 && <span className="tab-count">{items.length}</span>}
      </button>
      <button
        className={`category-tab${tab === 'history' ? ' active' : ''}`}
        onClick={() => setTab('history')}
      >
        历史{histAll.length > 0 && <span className="tab-count">{histAll.length}</span>}
      </button>
      <button
        className={`category-tab${tab === 'offline' ? ' active' : ''}`}
        onClick={() => setTab('offline')}
      >
        离线{offlineTotal > 0 && <span className="tab-count">{offlineTotal}</span>}
      </button>
    </div>
  );

  const searchBar = (
    <div className="shelf-search">
      <SearchOutlined />
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="搜索书名或作者"
        aria-label="在书架中搜索"
      />
      {query && (
        <button
          type="button"
          className="shelf-search-clear"
          aria-label="清除搜索"
          onClick={() => setQuery('')}
        >
          ×
        </button>
      )}
    </div>
  );

  // ---------- 离线 ----------
  // 下到本地的书：正文已经在章节缓存里，断网也能打开
  if (tab === 'offline') {
    const done = offlineItems.filter((it) => it.state === 'done').length + audioOffline.length;
    const selectionKey = (kind: 'offline' | 'audio', id: string) => `${kind}:${id}`;
    const allOfflineKeys = [
      ...offlineItems.map((it) => selectionKey('offline', it.bookId)),
      ...audioOffline.map((record) => selectionKey('audio', record.book.id)),
    ];
    const visibleOfflineKeys = [
      ...[...dramaOfflineShown, ...textOfflineShown].map((it) => selectionKey('offline', it.bookId)),
      ...audioOfflineShown.map((record) => selectionKey('audio', record.book.id)),
    ];
    const selectedValid = [...offlineSelected].filter((key) => allOfflineKeys.includes(key));
    const allVisibleSelected = visibleOfflineKeys.length > 0
      && visibleOfflineKeys.every((key) => offlineSelected.has(key));
    const toggleSelected = (key: string, checked?: boolean) => {
      setOfflineSelected((current) => {
        const next = new Set(current);
        const shouldSelect = checked ?? !next.has(key);
        if (shouldSelect) next.add(key);
        else next.delete(key);
        return next;
      });
    };
    const enterOfflineSelect = (key: string) => {
      setOfflineSelectMode(true);
      setOfflineSelected(new Set([key]));
    };
    const exitOfflineSelect = () => {
      setOfflineSelectMode(false);
      setOfflineSelected(new Set());
    };
    const refreshOffline = async () => {
      const list = await api.offlineList();
      setOfflineItems(list);
      const map: Record<string, OfflineItem> = {};
      list.forEach((it) => { map[it.bookId] = it; });
      setOfflineMap(map);
      setLocalAudio(readLocalAudioHistory());
    };
    const removeOne = async (bookId: string) => {
      try {
        // 下载中点删除也要真停下来：先取消再删，不然后台还在往盘里写
        const target = offlineItems.find((it) => it.bookId === bookId);
        if (target?.state === 'downloading') {
          await api.offlineCancel(bookId).catch(() => undefined);
        }
        await api.offlineRemove(bookId);
        useDramaDownloads.getState().remove(bookId);
        await refreshOffline();
      } catch (e) {
        setHistErr(errText(e));
      }
    };
    const removeSelected = async () => {
      const targets = selectedValid.map((key) => {
        const separator = key.indexOf(':');
        return { kind: key.slice(0, separator), id: key.slice(separator + 1) };
      });
      if (!targets.length) return;
      offlineAbortRef.current = false;
      setOfflineAbortRequested(false);
      setOfflineDeleting(true);
      setOfflineProgress({ done: 0, total: targets.length });
      let removed = 0;
      let failed = 0;
      let processed = 0;
      const remaining: string[] = [];
      const audioIds = targets.filter((target) => target.kind === 'audio').map((target) => target.id);
      const offlineTargets = targets.filter((target) => target.kind === 'offline');
      if (audioIds.length) {
        try {
          if (!api.canCacheResources) throw new Error('当前服务端不支持删除听书资源，请更新客户端');
          const resources = await api.cacheResources('audio');
          const idSet = new Set(audioIds);
          const keys = resources.filter((item) => idSet.has(item.bookId)).map((item) => item.key);
          if (keys.length) await api.clearCacheEntries('audio', keys);
          const idSetToForget = new Set(audioIds);
          for (const job of Object.values(useAudioDownloads.getState().jobs)) {
            if (idSetToForget.has(job.bookId)) useAudioDownloads.getState().remove(job.key);
          }
          forgetAudioDownloads(audioIds);
          removed += audioIds.length;
          processed += audioIds.length;
          setOfflineProgress({ done: processed, total: targets.length });
        } catch (e) {
          message.error(errText(e));
          setOfflineDeleting(false);
          setOfflineProgress(null);
          setOfflineAbortRequested(false);
          offlineAbortRef.current = false;
          return;
        }
      }
      for (let i = 0; i < offlineTargets.length; i += 1) {
        if (offlineAbortRef.current) {
          remaining.push(...offlineTargets.slice(i).map((target) => selectionKey('offline', target.id)));
          break;
        }
        const target = offlineTargets[i];
        try {
          const job = offlineItems.find((it) => it.bookId === target.id);
          if (job?.state === 'downloading') await api.offlineCancel(target.id).catch(() => undefined);
          await api.offlineRemove(target.id);
          useDramaDownloads.getState().remove(target.id);
          removed += 1;
        } catch {
          failed += 1;
          remaining.push(selectionKey('offline', target.id));
        }
        processed += 1;
        setOfflineProgress({ done: processed, total: targets.length });
      }
      await refreshOffline().catch(() => undefined);
      setOfflineDeleting(false);
      setOfflineProgress(null);
      setOfflineAbortRequested(false);
      const aborted = offlineAbortRef.current && processed < targets.length;
      offlineAbortRef.current = false;
      if (aborted || failed) {
        setOfflineSelected(new Set(remaining));
        if (aborted) {
          message.info(`已中止：删除了 ${removed} 项，剩余 ${remaining.length} 项保留`);
        } else {
          message.error(`${failed} 项没能删除，请重试`);
        }
        return;
      }
      if (!remaining.length) {
        setOfflineSelected(new Set());
        setOfflineSelectMode(false);
      }
      message.success(`已删除 ${removed} 项本地缓存`);
    };
    const selectionCheckbox = (key: string) => (
      <span
        className="offline-select-check"
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <Checkbox
          checked={offlineSelected.has(key)}
          onChange={(event) => toggleSelected(key, event.target.checked)}
          aria-label="选择这一项离线内容"
        />
      </span>
    );
    const offlineCard = (it: OfflineItem) => (
      <div
        key={it.bookId}
        className={`book-card bookshelf-card offline-card${offlineSelectMode ? ' selecting' : ''}${offlineSelected.has(selectionKey('offline', it.bookId)) ? ' selected' : ''}`}
        {...longPressHandlers(() => enterOfflineSelect(selectionKey('offline', it.bookId)), offlineSelectMode)}
        onContextMenu={(event) => {
          if (offlineSelectMode || longPressOrigin.current !== null || longPressFired.current) event.preventDefault();
        }}
        onClick={() => {
          if (consumeLongPressClick()) return;
          if (offlineSelectMode) toggleSelected(selectionKey('offline', it.bookId));
          else nav(it.drama ? `/drama/${it.seriesId || it.bookId}` : `/book/${it.bookId}`);
        }}
      >
        {offlineSelectMode ? selectionCheckbox(selectionKey('offline', it.bookId)) : (
          <button
            className="bookshelf-remove"
            title="删除本地缓存"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              void removeOne(it.bookId);
            }}
          >
            ×
          </button>
        )}
        <div className="offline-cover">
          {it.cover && !coverErr[it.bookId] ? (
            <img
              className="offline-cover-img"
              src={imageSrc(it.cover)}
              alt=""
              loading="lazy"
              draggable={false}
              onError={() => setCoverErr((m) => ({ ...m, [it.bookId]: true }))}
            />
          ) : (
            <span>{it.title.slice(0, 1) || '书'}</span>
          )}
          {bookBadges({ comic: it.comic, comicLayout: it.comicLayout, drama: it.drama })}
        </div>
        <div className="book-title" title={it.title}>{it.title}</div>
        <div className="book-author">
          {it.drama
            ? `短剧 · 已缓存 ${it.cached ?? it.done} 集`
            : it.cachedOnly
              ? `已缓存 ${it.cached ?? it.done} 章`
            : it.state === 'done' ? '已下载' : it.state === 'downloading' ? '下载中' : it.state === 'error' ? '出错' : '已取消'}
          {!it.drama && it.failed > 0 && it.state !== 'downloading' ? ` · ${it.failed} 章未取到` : ''}
        </div>
        <ProgressBar className="offline-progress" value={offlineProgressValue(it)} />
        <div className="bookshelf-progress">
          {offlineProgressText(it)}
        </div>
        {it.drama && !offlineSelectMode && (
          <button
            type="button"
            className="offline-series-play"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              if (consumeLongPressClick()) return;
              nav(offlineDramaPath(it.seriesId || '', it.bookId));
            }}
          >
            离线全剧
          </button>
        )}
      </div>
    );
    return (
      <div>
        <div className="shelf-header">
          <h1 className="page-title">离线内容</h1>
          <span className="shelf-sync as-text">
            {offlineTotal === 0 ? '还没有下载的内容' : `${done} 项已下载完成，共 ${offlineTotal} 项`}
          </span>
        </div>
        {tabs}
        {searchBar}
        <KindBar counts={offlineKindCounts} total={offlineTotal} active={kind} onSelect={setKind} />
        {!api.canOffline && offlineTotal === 0 ? (
          <div className="empty-state">
            <p>当前客户端不支持离线下载</p>
            <p>用桌面版或新版网关打开才能把整本书存到本地</p>
          </div>
        ) : offlineTotal === 0 ? (
          <div className="empty-state">
            <p>{offlineLoaded ? '还没有离线内容' : '正在读取本地缓存…'}</p>
            <p>在书籍详情页点「离线下载」，或在短剧页选集下载，内容会存到本地</p>
          </div>
        ) : offlineShown.length + audioOfflineShown.length === 0 ? (
          <div className="empty-state">
            <p>{keyword ? `没有匹配「${query.trim()}」的离线内容` : '这个分类还没有离线内容'}</p>
          </div>
        ) : (
          <div>
            {audioOfflineShown.length > 0 && (
              <section className="offline-section">
                <h2 className="section-title">听书缓存</h2>
                <div className="book-grid">
                  {audioOfflineShown.map((record) => {
                    const bookId = record.book.id;
                    const cached = audioRecordCacheIDs(record).length;
                    const episodeMode = !!record.abookId && !!record.episodeCache?.[record.abookId]?.length;
                    // 主播离线按「集」算，分母要是有声书分集数；小说章节数会把进度条压扁
                    const chapters = episodeMode
                      ? (record.episodeTotal || cached)
                      : (record.chapters || cached);
                    const starting = !!audioStarting[bookId];
                    return (
                      <div
                        key={bookId}
                        className={`book-card bookshelf-card offline-card${offlineSelectMode ? ' selecting' : ''}${offlineSelected.has(selectionKey('audio', bookId)) ? ' selected' : ''}`}
                        {...longPressHandlers(() => enterOfflineSelect(selectionKey('audio', bookId)), offlineSelectMode)}
                        onContextMenu={(event) => {
                          if (offlineSelectMode || longPressOrigin.current !== null || longPressFired.current) event.preventDefault();
                        }}
                        onClick={() => {
                          if (consumeLongPressClick()) return;
                          if (offlineSelectMode) toggleSelected(selectionKey('audio', bookId));
                          else void continueAudio(record);
                        }}
                      >
                        {offlineSelectMode && selectionCheckbox(selectionKey('audio', bookId))}
                        <div className="offline-cover">
                          {record.book.cover && !coverErr[bookId] ? (
                            <img
                              className="offline-cover-img"
                              src={imageSrc(record.book.cover)}
                              alt=""
                              loading="lazy"
                              draggable={false}
                              onError={() => setCoverErr((m) => ({ ...m, [bookId]: true }))}
                            />
                          ) : (
                            <span>{record.book.title.slice(0, 1) || '书'}</span>
                          )}
                          {bookBadges({ audio: true })}
                        </div>
                        <div className="book-title" title={record.book.title}>{record.book.title}</div>
                        <div className="book-author">{record.book.author || '听书'}</div>
                        <ProgressBar
                          className="offline-progress"
                          value={chapters ? Math.min(1, cached / chapters) : undefined}
                        />
                        <div className="bookshelf-progress">
                          {episodeMode
                            ? `已缓存 ${cached}${chapters && chapters !== cached ? ` / ${chapters}` : ''} 集`
                            : `已缓存 ${cached} / ${chapters} 章`}
                        </div>
                        <div className="bookshelf-progress">
                          {(episodeMode ? record.episodeTitle : record.chapterTitle)
                            ? `听到：${episodeMode ? record.episodeTitle : record.chapterTitle}`
                            : '上次听：书封页'}
                        </div>
                        <button
                          className="offline-listen-btn"
                          disabled={starting || offlineSelectMode}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void continueAudio(record);
                          }}
                        >
                          {starting ? '正在打开…' : '继续听'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
            {dramaOfflineShown.length > 0 && (
              <section className="offline-section">
                <h2 className="section-title">短剧</h2>
                <div className="book-grid">
                  {dramaOfflineShown.map(offlineCard)}
                </div>
              </section>
            )}
            {textOfflineShown.length > 0 && (
              <section className="offline-section">
                {(audioOfflineShown.length > 0 || dramaOfflineShown.length > 0) && (
                  <h2 className="section-title">正文与漫画</h2>
                )}
                <div className="book-grid">
                  {textOfflineShown.map(offlineCard)}
                </div>
              </section>
            )}
          </div>
        )}
        {offlineSelectMode && (
          <div className="batch-bar" role="region" aria-label="离线内容批量操作">
            <span className="batch-count">已选 {selectedValid.length} 项</span>
            {offlineDeleting ? (
              <>
                <span className="batch-progress">
                  删除中 {offlineProgress?.done ?? 0}/{offlineProgress?.total ?? selectedValid.length}
                </span>
                <button
                  type="button"
                  className="btn-secondary batch-btn"
                  disabled={offlineAbortRequested}
                  onClick={() => {
                    offlineAbortRef.current = true;
                    setOfflineAbortRequested(true);
                  }}
                >
                  {offlineAbortRequested ? '正在中止…' : '中止'}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn-secondary batch-btn"
                  disabled={visibleOfflineKeys.length === 0}
                  onClick={() => setOfflineSelected(allVisibleSelected
                    ? new Set()
                    : new Set([...offlineSelected, ...visibleOfflineKeys]))}
                >
                  {allVisibleSelected ? '取消全选' : '全选'}
                </button>
                <button type="button" className="btn-secondary batch-btn" onClick={exitOfflineSelect}>
                  退出
                </button>
                <Popconfirm
                  title={`删除选中的 ${selectedValid.length} 项缓存？`}
                  description="只删除已下载资源，书架和阅读历史不受影响。"
                  okText="删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  disabled={selectedValid.length === 0}
                  onConfirm={() => { void removeSelected(); }}
                >
                  <button
                    type="button"
                    className="btn-primary batch-btn danger"
                    disabled={selectedValid.length === 0}
                  >
                    删除缓存{selectedValid.length ? `（${selectedValid.length}）` : ''}
                  </button>
                </Popconfirm>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  // ---------- 历史 ----------
  if (tab === 'history') {
    return (
      <div>
        {historyHeader}
        {tabs}
        {searchBar}
        <KindBar counts={histKindCounts} total={histAll.length} active={kind} onSelect={setKind} />
        {histErr && <div className="login-hint error">{histErr}</div>}
        {!user && histAll.length === 0 ? (
          <div className="empty-state">
            <p>登录后可以看到最近在读的书</p>
            <p>这里的数据来自番茄账号的阅读历史，按阅读时间倒序</p>
            <button className="btn-primary" onClick={openLogin} style={{ marginTop: 12 }}>
              登录番茄账号
            </button>
          </div>
        ) : histAll.length === 0 && histLoading ? (
          histSkeleton
        ) : histAll.length === 0 ? (
          <div className="empty-state">
            <p>还没有阅读记录</p>
            <p>在番茄小说或本客户端里打开过的书都会出现在这里，包括没加入书架、只点开过封面的</p>
          </div>
        ) : histShown.length === 0 ? (
          <div className="empty-state">
            <p>{keyword ? `没有匹配「${query.trim()}」的阅读记录` : '这个分类还没有阅读记录'}</p>
          </div>
        ) : (
          <div className="book-grid">
            {histShown.map((item) => (
              <div
                key={item.book.id}
                className="book-card bookshelf-card"
                onClick={() => openBook(item.book, item.lastReadChapterId)}
              >
                {offlineBadge(item.book.id)}
                {bookBadges(item.book)}
                <img
                  className="book-cover"
                  src={imageSrc(item.book.cover) || undefined}
                  alt={item.book.title}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
                <div className="book-title" title={item.book.title}>{item.book.title}</div>
                <div className="book-author">{item.book.author}</div>
                <div className={`bookshelf-progress${item.lastReadChapterTitle ? '' : ' cover-only'}`}>
                  {historyProgressText(item)}
                </div>
                <div className="bookshelf-progress">{whenText(item.updatedAt)}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---------- 书架 ----------
  if (loading) {
    return (
      <div>
        {shelfHeader}
        {tabs}
        {histSkeleton}
      </div>
    );
  }

  return (
    <div>
      {shelfHeader}
      {tabs}
      {searchBar}
      {!loading && items.length > 0 && (
        <GroupBar
          items={items}
          active={group}
          onSelect={setGroup}
          updateCount={updatedIds.size}
          kind={kind}
          kindCounts={shelfKindCounts}
          onKind={setKind}
          ask={askName}
        />
      )}
      {nameModal}
      {items.length === 0 ? (
        <div className="empty-state">
          <p>书架空空如也</p>
          <p>去发现或搜索页面添加喜欢的书籍吧</p>
        </div>
      ) : shelfShown.length === 0 ? (
        <div className="empty-state">
          <p>
            {keyword
              ? `没有匹配「${query.trim()}」的书`
              : kind ? '这个分类还没有书' : group === UNGROUPED ? '书都已经分好组了' : '这个分组还没有书'}
          </p>
          {!kind && !keyword && <p>在「全部」里右键一本书，选「移到分组」</p>}
        </div>
      ) : (
        <div className="book-grid">
          {shelfShown.map((item) => (
            <Dropdown
              key={item.book.id}
              trigger={shelfSelectMode ? [] : ['contextMenu']}
              menu={cardMenu(item.book.id)}
            >
              <div
                className={`book-card bookshelf-card${shelfSelectMode ? ' selecting' : ''}${shelfSelected.has(item.book.id) ? ' selected' : ''}`}
                {...longPressHandlers(() => enterShelfSelect(item.book.id), shelfSelectMode)}
                onContextMenuCapture={(event) => {
                  if (shelfSelectMode || longPressOrigin.current !== null || longPressFired.current) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                }}
                onClick={() => {
                  if (consumeLongPressClick()) return;
                  if (!shelfSelectMode) {
                    openBook(item.book, item.lastReadChapterId);
                    return;
                  }
                  toggleShelfSelected(item.book.id);
                }}
              >
                {shelfSelectMode && (
                  <span
                    className="offline-select-check"
                    onClick={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                  >
                    <Checkbox
                      checked={shelfSelected.has(item.book.id)}
                      onChange={(event) => toggleShelfSelected(item.book.id, event.target.checked)}
                      aria-label="选择这一本收藏书籍"
                    />
                  </span>
                )}
                {!shelfSelectMode && (
                  <button
                    className="bookshelf-remove"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      void remove(item.book.id, item.book.bookType === '1' || item.book.audio ? '1' : '0');
                    }}
                  >
                    ×
                  </button>
                )}
                {offlineBadge(item.book.id)}
                <div className="bookshelf-cover-flags">
                  {bookBadges(item.book)}
                  {updateBadge(item)}
                </div>
                <img
                  className="book-cover"
                  src={imageSrc(item.book.cover) || undefined}
                  alt={item.book.title}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
                <div className="book-title" title={item.book.title}>{item.book.title}</div>
                <div className="book-author">{item.book.author}</div>
                {item.lastReadChapterTitle && (
                  <div className="bookshelf-progress">
                    读到：{item.lastReadChapterTitle}
                  </div>
                )}
                {chapterProgressText(item) && (
                  <div className="bookshelf-progress bookshelf-chapter-progress">
                    {chapterProgressText(item)}
                  </div>
                )}
                {!item.lastReadChapterTitle && item.progress > 0 && (
                  <div className="bookshelf-progress">已读 {Math.round(item.progress * 100)}%</div>
                )}
              </div>
            </Dropdown>
          ))}
        </div>
      )}
      {shelfSelectMode && (
        <div className="batch-bar" role="region" aria-label="书架批量操作">
          <span className="batch-count">
            已选 {shelfDeleting ? (shelfProgress?.total ?? shelfSelected.size) : selectedShelfCount} 本
          </span>
          {shelfDeleting ? (
            <>
              <span className="batch-progress">
                取消中 {shelfProgress?.done ?? 0}/{shelfProgress?.total ?? selectedShelfCount}
              </span>
              <button
                type="button"
                className="btn-secondary batch-btn"
                disabled={shelfAbortRequested}
                onClick={() => {
                  shelfAbortRef.current = true;
                  setShelfAbortRequested(true);
                }}
              >
                {shelfAbortRequested ? '正在中止…' : '中止'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn-secondary batch-btn"
                disabled={visibleShelfIDs.length === 0}
                onClick={() => setShelfSelected(allShelfVisibleSelected
                  ? new Set()
                  : new Set([...shelfSelected, ...visibleShelfIDs]))}
              >
                {allShelfVisibleSelected ? '取消全选' : '全选'}
              </button>
              <button type="button" className="btn-secondary batch-btn" onClick={exitShelfSelect}>
                退出
              </button>
              <Popconfirm
                title={`取消收藏选中的 ${selectedShelfCount} 本？`}
                description="只从书架移除，不会删除阅读历史和本地缓存。"
                okText="取消收藏"
                cancelText="再想想"
                okButtonProps={{ danger: true }}
                disabled={selectedShelfCount === 0}
                onConfirm={() => { void removeShelfSelected(); }}
              >
                <button
                  type="button"
                  className="btn-primary batch-btn danger"
                  disabled={selectedShelfCount === 0}
                >
                  取消收藏{selectedShelfCount ? `（${selectedShelfCount}）` : ''}
                </button>
              </Popconfirm>
            </>
          )}
        </div>
      )}
    </div>
  );
}
