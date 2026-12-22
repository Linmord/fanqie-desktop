import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeftOutlined, CloudDownloadOutlined, CustomerServiceOutlined, DeleteOutlined,
} from '@ant-design/icons';
import InlineLoading from '@/components/InlineLoading';
import BookBadges from '@/components/BookBadges';
import { humanizeError } from '@/utils/toast';
import { imageSrc } from '@/utils/image';
import * as api from '@/services/api';
import { loadCatalog, peekCatalog } from '@/services/catalog';
import { loadDramaAdaptations, type DramaAdaptation } from '@/services/dramaAdaptations';
import {
  dramaAdaptationCategory, dramaSeasonLabel, isAudiobookAdaptation, splitDramaAdaptationLayout,
} from '@/services/dramaAdaptationGroups';
import { useBookshelf } from '@/stores/bookshelf';
import { useReader } from '@/stores/reader';
import { useAudio } from '@/stores/audio';
import { isOfflineJobActive, useOfflineDownloads } from '@/stores/offlineDownloads';
import {
  COMIC_QUALITY_OPTIONS, normalizeComicQuality, readComicDownloadQuality, writeComicDownloadQuality,
} from '@/services/downloadPrefs';
import { taskSpeedText } from '@/services/downloadMetrics';
import type { Book, Chapter, ComicQuality, OfflineItem } from '@/types';

// 统一走 humanizeError：不把接口地址和 tcp 细节甩给用户
const errText = (e: unknown) => humanizeError(e, '操作失败');

const STATE_TEXT: Record<OfflineItem['state'], string> = {
  downloading: '下载中',
  done: '已离线',
  canceled: '已暂停',
  error: '下载失败',
};

// 从正文退回来要落在原来的位置，别又滚到顶部
const scrollMemo = new Map<string, number>();

export default function BookDetail() {
  const { id } = useParams<{ id: string }>();
  const nav = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { isInShelf, add, remove } = useBookshelf();

  const [book, setBook] = useState<Book | null>(null);
  // 封面加载失败（多见于断网）：换成占位块，不要一直挂着破图
  const [coverErr, setCoverErr] = useState(false);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState<OfflineItem | null>(null);
  const [offlineErr, setOfflineErr] = useState('');
  const [starting, setStarting] = useState(false);
  const [comicQuality, setComicQuality] = useState<ComicQuality>(() => readComicDownloadQuality());
  const [listenErr, setListenErr] = useState('');
  const [chapterHint, setChapterHint] = useState('');
  const [listenStarting, setListenStarting] = useState(false);
  // 同一本书可能有多季/多部改编剧；探活成功才放出来
  const [adaptations, setAdaptations] = useState<DramaAdaptation[]>([]);
  const [adaptationLoading, setAdaptationLoading] = useState(true);
  const [adaptationKind, setAdaptationKind] = useState<'comic' | 'live' | 'ai' | 'audio' | ''>('');
  const [otherExpanded, setOtherExpanded] = useState(false);
  const [seriesExpanded, setSeriesExpanded] = useState(false);
  const [gridColumns, setGridColumns] = useState(8);
  const [expandedSeries, setExpandedSeries] = useState('');
  const autoListenRef = useRef('');
  const offlineJob = useOfflineDownloads((s) => (id ? s.jobs[id] : undefined));
  const offlineActive = isOfflineJobActive(offlineJob);
  const viewOffline: OfflineItem | null = offlineJob
    ? {
      bookId: offlineJob.bookId,
      title: offlineJob.title,
      total: offlineJob.total,
      done: offlineJob.done,
      failed: offlineJob.failed,
      percent: offlineJob.percent,
      state: offlineJob.state === 'queued' ? 'downloading' : offlineJob.state,
      error: offlineJob.error,
      missing: offlineJob.missing,
      startedAt: offlineJob.startedAt,
      updatedAt: offlineJob.updatedAt,
      comic: offlineJob.comic,
      comicLayout: offlineJob.comicLayout || undefined,
      comicQuality: offlineJob.comicQuality,
      images: offlineJob.images,
      imagesDone: offlineJob.imagesDone,
      chapters: offlineJob.chapters,
      cached: offlineJob.cached,
      cover: offlineJob.cover,
    }
    : offline;

  const inShelf = id ? isInShelf(id) : false;
  const contentRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    const measure = () => {
      const next = Math.max(1, Math.floor((root.clientWidth + 14) / (100 + 14)));
      setGridColumns((current) => (current === next ? current : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [book?.id]);
  const listening = useAudio((s) => !!id && s.open && s.bookId === id);
  const audioPlaying = useAudio((s) => !!id && s.open && s.bookId === id && s.playing);
  const audioLoading = useAudio((s) => !!id && s.open && s.bookId === id && s.loading);
  const audioChapterId = useAudio((s) => (id && s.open && s.bookId === id ? s.chapterId : ''));
  const audioError = useAudio((s) => (id && s.open && s.bookId === id ? s.error : ''));
  const autoListen = searchParams.get('listen') === '1';
  const autoAbook = searchParams.get('abook') || '';
  const originId = searchParams.get('originId') || '';
  const narrationAuto = searchParams.get('narration') === '1';
  const kindCounts = { comic: 0, live: 0, ai: 0, audio: 0 };
  for (const item of adaptations) {
    const kind = dramaAdaptationCategory(item);
    if (kind) kindCounts[kind] += 1;
  }
  const availableKinds = [
    { key: 'comic', label: '漫剧' },
    { key: 'live', label: '真人剧' },
    { key: 'ai', label: 'AI剧' },
    { key: 'audio', label: '听书' },
  ].filter(({ key }) => kindCounts[key as keyof typeof kindCounts] > 0) as Array<{ key: 'comic' | 'live' | 'ai' | 'audio'; label: string }>;
  const effectiveKind = adaptationKind && kindCounts[adaptationKind] > 0 ? adaptationKind : availableKinds[0]?.key || '';
  const shownAdaptations = adaptations.filter((item) => dramaAdaptationCategory(item) === effectiveKind);
  const shownLayout = useMemo(() => splitDramaAdaptationLayout(shownAdaptations), [shownAdaptations]);
  const seriesNeedsMore = shownLayout.series.length > gridColumns;
  const seriesInlineMore = seriesNeedsMore && gridColumns > 1;
  const seriesShown = seriesExpanded
    ? shownLayout.series
    : shownLayout.series.slice(0, Math.max(1, gridColumns - (seriesInlineMore ? 1 : 0)));
  const otherNeedsMore = shownLayout.other.length > gridColumns;
  const otherInlineMore = otherNeedsMore && gridColumns > 1;
  const otherShown = otherExpanded
    ? shownLayout.other
    : shownLayout.other.slice(0, Math.max(1, gridColumns - (otherInlineMore ? 1 : 0)));
  const expandedGroup = shownLayout.series.find((group) => group.base === expandedSeries);
  useEffect(() => {
    setOtherExpanded(false);
    setSeriesExpanded(false);
    setExpandedSeries('');
  }, [effectiveKind]);

  const openAdaptation = (item: DramaAdaptation) => {
    if (isAudiobookAdaptation(item)) {
      const audioId = item.seriesId;
      const baseId = book?.id || id || '';
      const go = (readId: string) => {
        const query = new URLSearchParams({ listen: '1' });
        if (audioId) query.set('abook', audioId);
        nav(`/reader/${encodeURIComponent(readId)}?${query.toString()}`);
      };
      // 小说自己的听书改编：当前书就是正文，直接进；
      // 漫画（小说漫改）的听书改编背后是原小说：先用有声版反查 novelId，别落进漫画正文。
      if (!book?.comic || !audioId) {
        go(baseId);
        return;
      }
      void api.audioOrigin(audioId).then((origin) => {
        go(origin?.novelId || baseId);
      }).catch(() => go(baseId));
      return;
    }
    nav(`/drama/${encodeURIComponent(item.seriesId)}`);
  };
  // 本地书架里的短剧条目优先：云端同 ID 详情可能返回普通书，不能拿它覆盖剧对象
  const shelfBook = useBookshelf((s) => (id ? s.items.find((i) => i.book.id === id)?.book : undefined));

  // 短剧条目误进详情页时直接回播放器，绝不把剧当正文打开
  useEffect(() => {
    const dramaBook = book?.drama ? book : shelfBook?.drama ? shelfBook : undefined;
    const seriesId = dramaBook?.seriesId || (dramaBook ? dramaBook.id : '');
    if (seriesId) nav(`/drama/${seriesId}`, { replace: true });
  }, [book, shelfBook, nav]);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    autoListenRef.current = '';
    setListenErr('');
    setChapterHint('');
    setListenStarting(false);

    // 缓存命中就直接铺出来，不再进 loading 态（阅读页也会往同一个缓存里写）
    const hit = peekCatalog(id);
    if (hit) {
      setBook(hit.book);
      setChapters(hit.chapters);
      setLoading(false);
    } else {
      setLoading(true);
      loadCatalog(id)
        .then((entry) => {
          if (!alive) return;
          setBook(entry.book);
          setChapters(entry.chapters);
          setLoading(false);
        })
        .catch(() => {
          if (alive) setLoading(false);
        });
    }

    if (api.canOffline) {
      api
        .offlineStatus(id)
        .then((it) => alive && setOffline(it))
        .catch(() => alive && setOffline(null));
      void useOfflineDownloads.getState().sync();
    }

    return () => {
      alive = false;
    };
  }, [id]);

  useEffect(() => {
    if (!id) {
      setAdaptations([]);
      setAdaptationLoading(false);
      return;
    }
    let alive = true;
    setAdaptations([]);
    setAdaptationLoading(true);
    setOtherExpanded(false);
    setSeriesExpanded(false);
    setExpandedSeries('');
    loadDramaAdaptations(id, '', (items) => {
      if (alive) setAdaptations(items.filter((item) => item.playable));
    })
      .then((items) => {
        if (!alive) return;
        setAdaptations(items.filter((item) => item.playable));
      })
      .catch(() => {
        if (alive) setAdaptations([]);
      })
      .finally(() => {
        if (alive) setAdaptationLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [id]);

  const startListeningAt = useCallback(async (chapterId: string, forceFromAudio = false) => {
    if (!book || book.id !== id || (!book.audio && !autoAbook && !originId)) return;
    setListenErr('');
    setChapterHint('');
    setListenStarting(true);
    try {
      // useAudio.start() 会从 reader store 拷贝目录快照，不能只等详情页自己的 chapters。
      await useReader.getState().loadChapters(book.id);
      const ready = forceFromAudio || useReader.getState().chapters.some((c) => c.id === chapterId);
      if (!ready) {
        setListenErr(useReader.getState().loadError || '章节列表还未准备好');
        return;
      }
      const audio = useAudio.getState();
      if (audio.open && audio.bookId === book.id) {
        if ((autoAbook || originId) && audio.toneKey !== `abook:${autoAbook || originId}`) {
          await audio.start({
            bookId: book.id,
            bookTitle: book.title,
            chapterId,
            para: 0,
            toneKey: `abook:${autoAbook || originId}`,
          });
          return;
        }
        if (audio.chapterId !== chapterId) audio.seekPara(chapterId, 0);
        return;
      }
      await audio.start({
        bookId: book.id,
        bookTitle: book.title,
        chapterId,
        para: 0,
        ...(autoAbook || originId ? { toneKey: `abook:${autoAbook || originId}` } : {}),
      });
    } catch (e) {
      setListenErr(errText(e));
    } finally {
      setListenStarting(false);
    }
  }, [autoAbook, book, id, originId]);

  useEffect(() => {
    if (!book || book.id !== id || (!book.audio && !autoAbook && !originId) || !autoListen) return;
    if (chapters.length === 0) {
      // 纯有声书偶尔没有可展示的正文目录，但主播接口仍能按书 id 起播。
      if (originId && !autoListenRef.current) {
        autoListenRef.current = book.id;
        void startListeningAt(book.id, true);
      }
      return;
    }
    if (autoListenRef.current === book.id) return;
    autoListenRef.current = book.id;
    const next = new URLSearchParams(searchParams);
    next.delete('listen');
    next.delete('abook');
    next.delete('originId');
    if (narrationAuto || autoAbook || originId) next.set('narration', '1');
    setSearchParams(next, { replace: true });
    void startListeningAt(chapters[0].id);
  }, [autoAbook, autoListen, book, chapters, id, narrationAuto, originId, searchParams, setSearchParams, startListeningAt]);

  // 记住滚动位置：.content 才是滚动容器（整个 #root 不滚），回来时还原
  useEffect(() => {
    if (loading) return;
    const el = contentRef.current?.closest('.content') as HTMLElement | null;
    if (!el) return;
    const saved = id ? scrollMemo.get(id) : undefined;
    if (saved) el.scrollTop = saved;
    const onScroll = () => {
      if (id) scrollMemo.set(id, el.scrollTop);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [id, loading]);

  const refreshOffline = useCallback(() => {
    if (!id || !api.canOffline) return;
    api.offlineStatus(id).then(setOffline).catch(() => undefined);
  }, [id]);

  useEffect(() => {
    refreshOffline();
  }, [refreshOffline, offlineJob?.state]);

  useEffect(() => {
    if (offlineJob?.comic) setComicQuality(normalizeComicQuality(offlineJob.comicQuality));
  }, [offlineJob?.comic, offlineJob?.comicQuality]);

  // 站内来过就能后退，直接开链接进来的就退到发现页
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === 'number' && idx > 0) nav(-1);
    else nav('/');
  };

  const startOffline = useCallback(async () => {
    if (!book) return;
    setOfflineErr('');
    setStarting(true);
    try {
      const job = await useOfflineDownloads.getState().start({
        bookId: book.id,
        title: book.title,
        cover: book.cover || '',
        comic: !!book.comic,
        comicLayout: book.comicLayout,
        comicQuality: book.comic ? comicQuality : undefined,
      });
      if (!job) {
        const failed = useOfflineDownloads.getState().jobs[book.id];
        setOfflineErr(failed?.error || '开始下载失败');
      }
    } finally {
      setStarting(false);
    }
  }, [book, comicQuality]);

  const cancelOffline = useCallback(async () => {
    if (!book) return;
    setOfflineErr('');
    await useOfflineDownloads.getState().cancel(book.id);
    refreshOffline();
  }, [book, refreshOffline]);

  const removeOffline = useCallback(async () => {
    if (!book) return;
    setOfflineErr('');
    await useOfflineDownloads.getState().remove(book.id);
    if (!useOfflineDownloads.getState().jobs[book.id]) {
      setOffline(null);
    }
  }, [book]);

  const changeComicQuality = (value: ComicQuality) => {
    setComicQuality(value);
    writeComicDownloadQuality(value);
  };

  const backBar = (
    <button className="detail-back" onClick={goBack}>
      <ArrowLeftOutlined /> 返回
    </button>
  );

  if (loading) {
    return (
      <div ref={contentRef}>
        {backBar}
        <div className="detail-skeleton">
          <div className="skeleton-cover" />
          <div className="detail-skeleton-info">
            <div className="skeleton-line big" />
            <div className="skeleton-line short" />
            <div className="skeleton-line" />
            <div className="skeleton-line" />
            <div className="skeleton-line short" />
          </div>
        </div>
      </div>
    );
  }
  if (!book) {
    // 有离线记录却拿不到详情，说明是断网了而不是这本书真的不存在：
    // 说成「书籍不存在」会让人以为下载白做了。
    return (
      <div ref={contentRef}>
        {backBar}
        <div className="empty-state">
          {viewOffline ? (
            <>
              <p>离线资料不全</p>
              <p className="empty-sub">
                本地已存 {viewOffline.cached} / {viewOffline.chapters || viewOffline.total} 章，但这次取不到书名和简介。
                联网后打开一次就能补全，已下载的正文和图片不受影响。
              </p>
            </>
          ) : (
            <p>书籍不存在</p>
          )}
        </div>
      </div>
    );
  }

  const startReading = () => {
    if (chapters.length > 0) {
      nav(`/reader/${book.id}/${chapters[0].id}`);
    }
  };

  // 离线按钮的四种形态：没下过 / 下载中 / 下完 / 断了
  const offlineButton = (() => {
    if (!api.canOffline) return null;
    if (!viewOffline) {
      return (
        <button className="btn-secondary" onClick={startOffline} disabled={starting || chapters.length === 0}>
          <CloudDownloadOutlined /> {starting ? '准备中…' : '下载离线'}
        </button>
      );
    }
    if (offlineActive || viewOffline.state === 'downloading') {
      const rate = offlineJob
        ? taskSpeedText(offlineJob.speedBps, offlineJob.etaSec)
        : '';
      // 和书架「同步中」、关于里「检查更新」共用同一套转圈，不再单独画进度条
      return (
        <button className="btn-secondary offline-progress" onClick={cancelOffline} title="点击暂停">
          <InlineLoading
            inline
            text={viewOffline.comic ? '下载图片中…' : '下载中…'}
            extra={`${viewOffline.done} / ${viewOffline.total}${viewOffline.comic ? ` · 图 ${viewOffline.imagesDone || 0}/${viewOffline.images}` : ' 章'}${rate ? ` · ${rate}` : ''}`}
          />
        </button>
      );
    }
    // 下完还有漏图的，按钮留着「补下载」，删除另给一个入口，不然就没地方点了
    const gap = viewOffline.comic && (viewOffline.images || 0) > (viewOffline.imagesDone || 0);
    if (viewOffline.state === 'done' && gap) {
      return (
        <span className="offline-done-wrap">
          <button className="btn-secondary offline-done" onClick={startOffline} title="把没下到的图补齐">
            <CloudDownloadOutlined />
            补下载 {viewOffline.imagesDone || 0} / {viewOffline.images} 图
          </button>
          <button className="btn-secondary" onClick={removeOffline} title="删除离线文件">
            <DeleteOutlined />
          </button>
        </span>
      );
    }
    return (
      <span className="offline-done-wrap">
        <button
          className="btn-secondary offline-done"
          onClick={viewOffline.state === 'done' ? removeOffline : startOffline}
          title={viewOffline.state === 'done' ? '删除离线文件' : '继续下载'}
        >
          {viewOffline.state === 'done' ? <DeleteOutlined /> : <CloudDownloadOutlined />}
          {viewOffline.state === 'done'
            ? `${STATE_TEXT.done} ${viewOffline.done} 章${viewOffline.images ? ` · ${viewOffline.imagesDone || 0} 图` : ''}`
            : `${STATE_TEXT[viewOffline.state]}，点此继续`}
        </button>
      </span>
    );
  })();

  return (
    <div ref={contentRef}>
      {backBar}
      <div className="detail-header">
        <div className="detail-cover-wrap">
          {coverErr || !book.cover ? (
            // 断网时封面地址取不回来，给个占位，别留一个破图框
            <div className="detail-cover detail-cover-empty">{book.title.slice(0, 2)}</div>
          ) : (
            <img
              className="detail-cover"
              src={imageSrc(book.cover)}
              alt={book.title}
              onError={() => setCoverErr(true)}
            />
          )}
          <BookBadges book={book} />
        </div>
        <div className="detail-info">
          <h1 className="detail-title">{book.title}</h1>
          <div className="detail-meta">
            <span>{book.author}</span>
            <span>{book.category}</span>
            <span>{book.status}</span>
            {book.audio && <span>有声书</span>}
            {book.wordCount > 0 && (
              <span>{(book.wordCount / 10000).toFixed(1)}万字</span>
            )}
          </div>
          <p className="detail-desc">{book.description}</p>
          <div className="detail-actions">
            <button className="btn-primary" onClick={startReading}>
              开始阅读
            </button>
            {book.audio && (
              <button
                className="btn-secondary"
                disabled={listenStarting || audioLoading || chapters.length === 0}
                onClick={() => {
                  if (listening) {
                    useAudio.getState().toggle();
                    return;
                  }
                  const first = chapters[0];
                  if (first) void startListeningAt(first.id);
                }}
              >
                <CustomerServiceOutlined />{' '}
                {listenStarting || audioLoading
                  ? '准备中…'
                  : audioError
                    ? '重试听书'
                    : listening
                      ? audioPlaying ? '暂停听书' : '继续听书'
                      : '开始听书'}
              </button>
            )}
            <button
              className="btn-secondary"
          onClick={() => {
            void (inShelf
              ? remove(book.id, book.bookType === '1' || book.audio ? '1' : '0')
              : add(book));
          }}
            >
              {inShelf ? '移出书架' : '加入书架'}
            </button>
            {!book.audio && offlineButton}
            {!book.audio && book.comic && (
              <label className="detail-download-quality">
                <span>下载画质</span>
                <select
                  className="settings-select"
                  aria-label="漫画下载画质"
                  value={comicQuality}
                  disabled={offlineActive || starting}
                  onChange={(event) => changeComicQuality(event.target.value as ComicQuality)}
                >
                  {COMIC_QUALITY_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {book.audio && (listenErr || audioError) && (
            <p className="offline-hint error">听书失败：{listenErr || audioError}</p>
          )}
          {book.audio && chapterHint && (
            <p className="offline-hint">{chapterHint}</p>
          )}
          {viewOffline?.state === 'done' && viewOffline.failed > 0 && (
            <p className="offline-hint">
              {viewOffline.failed} 章没取到正文（多半是会员章节），其余已保存在本地
            </p>
          )}
          {viewOffline?.state === 'done' && viewOffline.comic && (viewOffline.images || 0) > (viewOffline.imagesDone || 0) && (
            <p className="offline-hint">
              还有 {(viewOffline.images || 0) - (viewOffline.imagesDone || 0)} 张图没下到本地，点上面「补下载」补齐
            </p>
          )}
          {viewOffline?.state === 'error' && viewOffline.error && (
            <p className="offline-hint error">{viewOffline.error}</p>
          )}
          {offlineActive && offlineJob && (
            <p className="offline-hint">
              {taskSpeedText(offlineJob.speedBps, offlineJob.etaSec) || '正在估算速度与剩余时间…'}
              {offlineJob.comic ? ` · ${offlineJob.comicQuality === 'low' ? '流畅 480p' : '原画'}` : ''}
            </p>
          )}
          {offlineErr && <p className="offline-hint error">{offlineErr}</p>}
        </div>
      </div>

      {adaptationLoading && adaptations.length === 0 && (
        <>
          <h2 className="section-title">其他改编</h2>
          <div className="detail-drama-loading" role="status" aria-live="polite">
            <InlineLoading text="正在查找其他改编" hint="短剧、漫剧和听书会陆续出现" />
            <div className="drama-switch-other-list detail-drama-other detail-drama-loading-grid" aria-hidden="true">
              {Array.from({ length: 8 }, (_, index) => (
                <div className="skeleton-card detail-drama-skeleton-card" key={index}>
                  <div className="skeleton-cover" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line short" />
                </div>
              ))}
            </div>
          </div>
        </>
      )}

      {adaptations.length > 0 && (
        <>
          <h2 className="section-title">其他改编（{adaptations.length}部）</h2>
          <div className="category-tabs detail-drama-filters" role="group" aria-label="其他改编类型筛选">
            {availableKinds.map(({ key, label }) => (
              <button
                key={key}
                type="button"
                className={`category-tab${effectiveKind === key ? ' active' : ''}`}
                aria-pressed={effectiveKind === key}
                onClick={() => setAdaptationKind(key)}
              >
                {label}<span className="tab-count">{kindCounts[key]}</span>
              </button>
            ))}
          </div>
          {adaptationLoading && (
            <div className="detail-drama-progress" role="status" aria-live="polite">
              <InlineLoading
                inline
                text="正在继续查找同书改编"
                extra={`已发现 ${adaptations.length} 部`}
              />
            </div>
          )}
          {shownLayout.series.length > 0 && (
            <>
              <div className="detail-drama-series detail-drama-series-grid">
                {seriesShown.map((group) => {
                  const latest = group.items[group.items.length - 1];
                  const expanded = expandedSeries === group.base;
                  return (
                    <button
                      key={group.base}
                      type="button"
                      className="drama-switch-other-card detail-drama-series-card"
                      aria-expanded={expanded}
                      title={`${group.title} · 共${group.items.length}季`}
                      onClick={() => setExpandedSeries(expanded ? '' : group.base)}
                    >
                      <span className="drama-switch-other-cover">
                        {latest.cover ? (
                          <img src={imageSrc(latest.cover)} alt="" referrerPolicy="no-referrer" loading="lazy" />
                        ) : (
                          <span className="drama-switch-cover-empty" />
                        )}
                        <i className="drama-switch-kind-badge">系列 · {group.items.length}季</i>
                      </span>
                      <span className="drama-switch-other-info">
                        <span className="drama-switch-other-title">{group.title}</span>
                        <span className="drama-switch-other-meta">
                          {group.latestSeason ? `最新${group.latestSeason}` : `共${group.items.length}季`} · 选季
                        </span>
                      </span>
                    </button>
                  );
                })}
                {seriesNeedsMore && !seriesExpanded && seriesInlineMore && (
                  <button
                    type="button"
                    className="detail-drama-more-cell"
                    onClick={() => setSeriesExpanded(true)}
                  >
                    <span className="detail-drama-more-count">
                      +{shownLayout.series.length - seriesShown.length}
                    </span>
                    <span className="detail-drama-more-label">展开其余系列</span>
                  </button>
                )}
              </div>
              {seriesNeedsMore && !seriesExpanded && !seriesInlineMore && (
                <button
                  type="button"
                  className="detail-drama-more"
                  onClick={() => setSeriesExpanded(true)}
                >
                  展开其余 {shownLayout.series.length - seriesShown.length} 组
                </button>
              )}
              {seriesExpanded && seriesNeedsMore && (
                <button
                  type="button"
                  className="detail-drama-more"
                  onClick={() => setSeriesExpanded(false)}
                >
                  收起系列剧
                </button>
              )}
              {expandedGroup && (
                <section className="detail-drama-series-panel">
                  <button
                    type="button"
                    className="detail-drama-series-panel-head"
                    aria-expanded
                    onClick={() => setExpandedSeries('')}
                  >
                    <span className="detail-drama-series-panel-title">
                      <span className="drama-switch-series-prefix">系列剧 ·</span>
                      {expandedGroup.title}
                    </span>
                    <span className="detail-drama-series-panel-meta">
                      共{expandedGroup.items.length}季 · 收起
                    </span>
                  </button>
                  <div className="drama-switch-season-row detail-drama-season-row themed-hscroll">
                    {expandedGroup.items.map((it) => {
                      const season = dramaSeasonLabel(it.title);
                      return (
                        <button
                          key={it.seriesId}
                          type="button"
                          className="drama-switch-season-card"
                          title={it.title}
                          onClick={() => openAdaptation(it)}
                        >
                          <span className="drama-switch-season-cover">
                            {it.cover ? (
                              <img src={imageSrc(it.cover)} alt="" referrerPolicy="no-referrer" loading="lazy" />
                            ) : (
                              <span className="drama-switch-cover-empty" />
                            )}
                            {season && <i className="drama-switch-season-tag">{season}</i>}
                            {it.isMain && <i className="drama-switch-main">主改编</i>}
                          </span>
                          <span className="drama-switch-season-count">
                            {it.episodeCount > 0 ? `共${it.episodeCount}集` : '短剧'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}
          {shownLayout.other.length > 0 && (
            <div className="drama-switch-other-list detail-drama-other">
              {otherShown.map((item) => {
                const kind = dramaAdaptationCategory(item);
                return (
                  <button
                    key={item.seriesId}
                    type="button"
                    className="drama-switch-other-card"
                    title={item.title}
                    onClick={() => openAdaptation(item)}
                  >
                    <span className="drama-switch-other-cover">
                      {item.cover ? (
                        <img src={imageSrc(item.cover)} alt="" referrerPolicy="no-referrer" loading="lazy" />
                      ) : (
                        <span className="drama-switch-cover-empty" />
                      )}
                      <i className="drama-switch-kind-badge">{kind === 'audio' ? '听书' : item.dramaType || '改编'}</i>
                      {item.isMain && <i className="drama-switch-main">主改编</i>}
                    </span>
                    <span className="drama-switch-other-info">
                      <span className="drama-switch-other-title">{item.title}</span>
                      <span className="drama-switch-other-meta">
                        {item.episodeCount > 0 ? `共${item.episodeCount}集` : '短剧'}
                      </span>
                    </span>
                  </button>
                );
              })}
              {otherNeedsMore && !otherExpanded && otherInlineMore && (
                <button
                  type="button"
                  className="detail-drama-more-cell"
                  onClick={() => setOtherExpanded(true)}
                >
                  <span className="detail-drama-more-count">
                    +{shownLayout.other.length - otherShown.length}
                  </span>
                  <span className="detail-drama-more-label">展开其余改编</span>
                </button>
              )}
            </div>
          )}
          {otherNeedsMore && (otherExpanded || !otherInlineMore) && (
            <button
              type="button"
              className="detail-drama-more"
              onClick={() => setOtherExpanded((v) => !v)}
            >
              {otherExpanded ? '收起' : `展开其余 ${shownLayout.other.length - otherShown.length} 部`}
            </button>
          )}
        </>
      )}

      <h2 className="section-title">目录（{chapters.length}章）</h2>
      <ul className="chapter-list">
        {chapters.map((ch) => (
          <li
            key={ch.id}
            className={`chapter-item${book.audio && audioChapterId === ch.id ? ' active' : ''}`}
            onClick={() => {
              nav(`/reader/${book.id}/${ch.id}`);
            }}
          >
            <span className="chapter-name">
              {ch.title}
              {ch.isVip && <span style={{ color: 'var(--accent)', marginLeft: 6, fontSize: 11 }}>VIP</span>}
            </span>
            {book.audio && (
              <button
                className={`chapter-listen${audioChapterId === ch.id ? ' active' : ''}`}
                title="从这一章开始听书"
                aria-label={`从${ch.title}开始听书`}
                disabled={listenStarting}
                onClick={(e) => {
                  e.stopPropagation();
                  void startListeningAt(ch.id);
                }}
              >
                <CustomerServiceOutlined />
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
