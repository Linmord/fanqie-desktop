import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import BookBadges from '@/components/BookBadges';
import type { Book, RankBoardMeta } from '@/types';
import { humanizeError } from '@/utils/toast';
import { imageSrc } from '@/utils/image';

// 每个榜的当前批次存在本地，刷新页面时原样恢复，不再重新请求
const BOARD_CACHE_KEY = 'fanqie.board.v4.';
// 上次看的榜：从书详情返回首页时不要把用户甩回「推荐榜」
const HOME_TAB_KEY = 'fanqie.home.tab';

// App 榜单里带 read_count（「xx 人在读」的原始数），转成和 App 一样的口语写法
function readCountText(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, '')} 亿人在读`;
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万人在读`;
  return `${n} 人在读`;
}

type BoardData = { books: Book[]; desc: string };
type BoardCache = { round: number; books: Book[]; desc: string };

function readBoardCache(id: string): BoardCache | null {
  try {
    const raw = JSON.parse(localStorage.getItem(BOARD_CACHE_KEY + id) || 'null');
    if (!raw || !Array.isArray(raw.books) || raw.books.length === 0) return null;
    return { round: Number(raw.round) || 0, books: raw.books, desc: String(raw.desc || '') };
  } catch {
    return null;
  }
}

function writeBoardCache(id: string, round: number, books: Book[], desc: string) {
  try {
    localStorage.setItem(
      BOARD_CACHE_KEY + id,
      JSON.stringify({ round, books: books.slice(0, 40), desc } satisfies BoardCache),
    );
  } catch {
    /* 存不下就算了，只是少了秒开 */
  }
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" strokeLinecap="round" />
      <path d="M20 4v4h-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Home() {
  const nav = useNavigate();
  const [boards, setBoards] = useState<RankBoardMeta[]>([]);
  const [active, setActive] = useState(() => {
    try { return localStorage.getItem(HOME_TAB_KEY) || 'recommend'; } catch { return 'recommend'; }
  });
  // 每个榜自己的第几批：切榜不动别人的批次，切回来还是原来那批
  const [rounds, setRounds] = useState<Record<string, number>>({});
  // key = 榜名@批次，同一批只拉一次
  const [store, setStore] = useState<Record<string, BoardData>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fadeKey, setFadeKey] = useState(0);
  // 正在拉的那几批（key 集合），既用来防重也用来驱动按钮的加载态
  const [loadingSet, setLoadingSet] = useState<Record<string, true>>({});
  // 本地缓存恢复完之前不请求，否则刷新页面会先闪一下旧数据再被新数据覆盖
  const [hydrated, setHydrated] = useState(false);
  const inflight = useRef<Set<string>>(new Set());
  const openSeqRef = useRef(0);

  const round = rounds[active] ?? 0;
  const key = `${active}@${round}`;
  const data = store[key];
  let previousData: BoardData | undefined;
  let previousRound = -Infinity;
  const prefix = `${active}@`;
  for (const [storeKey, value] of Object.entries(store)) {
    if (!storeKey.startsWith(prefix)) continue;
    const storeRound = Number(storeKey.slice(prefix.length));
    if (!Number.isFinite(storeRound) || storeRound === round || storeRound <= previousRound) continue;
    previousRound = storeRound;
    previousData = value;
  }
  const visibleData = data || previousData;
  const error = errors[key] || '';

  useEffect(() => {
    // 听书榜直达口播稿后会从目录页一路返回首页；此时保留 URL 上刚选过的榜，
    // 不要被 HOME_TAB_KEY 里上次缓存的榜覆盖，否则看起来像点击没生效。
    if (new URLSearchParams(window.location.search).has('fromRank')) return;
    try { localStorage.setItem(HOME_TAB_KEY, active); } catch { /* 存不了就退回默认榜 */ }
  }, [active]);

  // 榜单目录 + 各榜上一次的批次，一次性从本地恢复
  useEffect(() => {
    api.rankBoards().then((list) => {
      if (list.length === 0) {
        setHydrated(true);
        return;
      }
      const restoredRounds: Record<string, number> = {};
      const restoredStore: Record<string, BoardData> = {};
      list.forEach((b) => {
        const c = readBoardCache(b.id);
        if (!c) return;
        restoredRounds[b.id] = c.round;
        restoredStore[`${b.id}@${c.round}`] = { books: c.books, desc: c.desc || b.desc };
      });
      setBoards(list);
      setRounds(restoredRounds);
      setStore(restoredStore);
      setActive((cur) => (list.some((b) => b.id === cur) ? cur : 'recommend'));
      setHydrated(true);
    });
  }, []);

  const board = boards.find((b) => b.id === active);

  useEffect(() => {
    if (!hydrated || !active) return;
    // 这一批已经有数据 / 正在拉，就什么都不做：刷新页面或切回来都不重复请求
    if (store[key] || inflight.current.has(key)) return;

    let cancelled = false;
    inflight.current.add(key);
    setLoadingSet((s) => ({ ...s, [key]: true }));
    api
      .rankBoard(active, active === 'random' || active === 'drama' || active === 'audio' ? 24 : 0)
      .then((res) => {
        if (cancelled) return;
        const desc = res.desc || board?.desc || '';
        setStore((s) => ({ ...s, [key]: { books: res.books, desc } }));
        writeBoardCache(active, round, res.books, desc);
        setErrors((current) => {
          if (!(key in current)) return current;
          const next = { ...current };
          delete next[key];
          return next;
        });
        setFadeKey((k) => k + 1);
      })
      .catch((e: Error) => {
        if (!cancelled) setErrors((s) => ({ ...s, [key]: humanizeError(e, '加载失败') }));
      })
      .finally(() => {
        inflight.current.delete(key);
        setLoadingSet((s) => {
          const next = { ...s };
          delete next[key];
          return next;
        });
      });

    return () => {
      cancelled = true;
    };
  }, [hydrated, active, key]);

  // 听书榜/听书推荐里的书可能是纯有声版 id：不等待接口，直接用榜单带的 novelId（或原 id）进正文；
  // 有声版 id 的原小说映射由阅读页后台补。是否真人主播也由阅读页拿到音色后判断。
  const openBook = useCallback((book: Book) => {
    ++openSeqRef.current;
    if (!book.audio) {
      nav(`/book/${book.id}`);
      return;
    }
    const textId = book.novelId && book.novelId !== book.id ? book.novelId : book.id;
    nav(`/reader/${encodeURIComponent(textId)}?listen=1`);
  }, [nav]);

  // random 是换一批的兜底通道，不作为 tab 出现
  const tabs = boards.filter((b) => b.id !== 'random');

  // 换一批：只把当前榜的批次加一，触发上面那个 effect 重新拉一次
  const refresh = useCallback(() => {
    setRounds((r) => ({ ...r, [active]: (r[active] ?? 0) + 1 }));
  }, [active]);

  const refreshing = !!loadingSet[key];
  const desc = visibleData?.desc || board?.desc || '';
  // 短剧榜里的是剧不是书：卡片点开是播放页，标题也不该叫「发现好书」
  const isDrama = active === 'drama';
  // 番茄听书榜是按实时听书热度排的固定榜单，不给「换一批」
  const canRefresh = active !== 'audio_hot';

  return (
    <div className="rank-page">
      <header className="rank-hero">
        <div className="rank-hero-text">
          <h1 className="rank-title">{isDrama ? '刷会儿短剧' : '发现好书'}</h1>
          <p className="rank-sub">{desc || '\u00a0'}</p>
        </div>
        {canRefresh && (
          <button
            className={`rank-refresh${refreshing ? ' loading' : ''}`}
            onClick={refresh}
            disabled={refreshing || boards.length === 0}
            title="重新拉一次这个榜，每次都是新的一批"
          >
            <RefreshIcon />
            {refreshing ? '换着…' : '换一批'}
          </button>
        )}
      </header>

      {boards.length === 0 ? (
        <div className="loading">
          <InlineLoading text="正在加载榜单…" />
        </div>
      ) : (
        <>
          <nav className="rank-tabs">
            {tabs.map((b) => (
              <button
                key={b.id}
                className={`rank-tab${active === b.id ? ' active' : ''}`}
                onClick={() => setActive(b.id)}
              >
                {b.name}
              </button>
            ))}
          </nav>

          {error && visibleData && (
            <div className="home-refresh-error" role="alert">
              <span>刷新失败：{error}</span>
              <button type="button" onClick={refresh}>重试</button>
            </div>
          )}
          {error && !visibleData ? (
            <div className="empty-state"><p>{error}</p></div>
          ) : !visibleData ? (
            <div className="rank-grid">
              {Array.from({ length: 12 }).map((_, i) => (
                <div className="rank-item skeleton-item" key={i}>
                  <div className="skeleton-cover" />
                  <div className="skeleton-line" />
                  <div className="skeleton-line short" />
                </div>
              ))}
            </div>
          ) : visibleData.books.length === 0 ? (
            <div className="empty-state">
              <p>{isDrama ? '暂时没拉到短剧，过会儿换个再试' : '这个榜单暂时没有数据，请稍后再试'}</p>
            </div>
          ) : (
            // key 跟着批次走，换一批时整块重挂一次，触发淡入动画
            <div className="rank-grid board-fade" key={fadeKey} aria-busy={refreshing || undefined}>
              {visibleData.books.map((b, i) => {
                // 短剧卡片显示集数 + 热度，点开是播放页而不是书详情
                const meta = (active === 'audio_hot' ? b.rankScore : '') || (b.drama
                  ? [b.episodeCount ? `${b.episodeCount} 集` : '', readCountText(b.readCount)].filter(Boolean).join(' · ')
                  : readCountText(b.readCount));
                const href = b.drama && b.seriesId ? `/drama/${b.seriesId}` : `/book/${b.id}`;
                return (
                  <article
                    key={b.id}
                    className="rank-item"
                    onClick={() => {
                      ++openSeqRef.current;
                      if (b.drama && b.seriesId) nav(href);
                      else openBook(b);
                    }}
                    title={b.title}
                  >
                    <div className="rank-cover">
                      <img
                        src={imageSrc(b.cover) || undefined}
                        alt={b.title}
                        loading="lazy"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.visibility = 'hidden';
                        }}
                      />
                      <BookBadges book={b} className="rank-badges" />
                      {active !== 'comic' && (
                        <span className={`rank-no${i < 3 ? ' hot' : ''}`}>{i + 1}</span>
                      )}
                    </div>
                    <h3 className="rank-name">{b.title}</h3>
                    <p className="rank-meta">
                      <span className="rank-author">{b.author}</span>
                      {meta && (
                        <>
                          <i className="rank-dot" />
                          <span>{meta}</span>
                        </>
                      )}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
