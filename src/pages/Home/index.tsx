import { useCallback, useEffect, useRef, useState } from 'react';
import BookCard from '@/components/BookCard';
import * as api from '@/services/api';
import type { Book, RankBoardMeta } from '@/types';

// 榜单目录由后端给（名称与说明都来自 App 侧的 cell 元信息），前端只保留分组渲染规则。
const GROUP_LABEL: Record<string, string> = { main: '官方榜', pick: '男频女频' };

// 每个榜的上一批结果存在本地，切回来先秒开
const BOARD_CACHE_KEY = 'fanqie.board.';

// App 榜单里带 read_count（「xx 人在读」的原始数），转成和 App 一样的口语写法
function readCountText(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, '')} 亿人在读`;
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')} 万人在读`;
  return `${n} 人在读`;
}

function readBoardCache(id: string): Book[] {
  try {
    const list = JSON.parse(localStorage.getItem(BOARD_CACHE_KEY + id) || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function writeBoardCache(id: string, books: Book[]) {
  try {
    localStorage.setItem(BOARD_CACHE_KEY + id, JSON.stringify(books.slice(0, 40)));
  } catch {
    /* 存不下就算了，只是少了秒开 */
  }
}

type BoardData = { books: Book[]; desc: string };

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" strokeLinecap="round" />
      <path d="M20 4v4h-4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Home() {
  const [boards, setBoards] = useState<RankBoardMeta[]>([]);
  const [active, setActive] = useState('recommend');
  // 每个榜自己的第几批：切榜不动别人的批次，切回来还是原来那批
  const [rounds, setRounds] = useState<Record<string, number>>({});
  // key = 榜名@批次，同一批只拉一次
  const [store, setStore] = useState<Record<string, BoardData>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fadeKey, setFadeKey] = useState(0);
  // 正在拉的那几批（key 集合），既用来防重也用来驱动按钮的加载态
  const [loadingSet, setLoadingSet] = useState<Record<string, true>>({});
  const inflight = useRef<Set<string>>(new Set());

  const round = rounds[active] ?? 0;
  const key = `${active}@${round}`;
  const data = store[key];
  const error = errors[key] || '';

  useEffect(() => {
    api.rankBoards().then((list) => {
      if (list.length === 0) return;
      setBoards(list);
      setActive((cur) => (list.some((b) => b.id === cur) ? cur : 'recommend'));
    });
  }, []);

  const board = boards.find((b) => b.id === active);

  useEffect(() => {
    if (!active) return;
    // 这一批已经有数据 / 正在拉，就什么都不做（切回来不重复请求）
    if (store[key] || inflight.current.has(key)) return;

    // 本地有缓存先顶上，再后台拉新的
    const cached = readBoardCache(active);
    if (cached.length > 0) {
      setStore((s) => (s[key] ? s : { ...s, [key]: { books: cached, desc: board?.desc || '' } }));
    }

    let cancelled = false;
    inflight.current.add(key);
    setLoadingSet((s) => ({ ...s, [key]: true }));
    api
      .rankBoard(active, active === 'random' ? 24 : 0)
      .then((res) => {
        if (cancelled) return;
        setStore((s) => ({ ...s, [key]: { books: res.books, desc: res.desc || board?.desc || '' } }));
        writeBoardCache(active, res.books);
        setFadeKey((k) => k + 1);
      })
      .catch((e: Error) => {
        if (!cancelled) setErrors((s) => ({ ...s, [key]: e.message || '加载失败' }));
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
  }, [active, key]);

  const groups = ['main', 'pick'].filter((g) =>
    boards.some((b) => b.group === g && b.id !== 'random'),
  );

  // 换一批：只把当前榜的批次加一，触发上面那个 effect 重新拉一次
  const refresh = useCallback(() => {
    setRounds((r) => ({ ...r, [active]: (r[active] ?? 0) + 1 }));
  }, [active]);

  const refreshing = !!loadingSet[key];

  return (
    <div>
      <h1 className="page-title">发现好书</h1>

      {boards.length === 0 ? (
        <div className="loading">加载中...</div>
      ) : (
        <>
          {groups.map((g) => (
            <div key={g} className="category-tabs board-tabs">
              <span className="board-group-label">{GROUP_LABEL[g] || g}</span>
              {boards
                .filter((b) => b.group === g && b.id !== 'random')
                .map((b) => (
                  <button
                    key={b.id}
                    className={`category-tab${active === b.id ? ' active' : ''}`}
                    onClick={() => setActive(b.id)}
                  >
                    {b.name}
                  </button>
                ))}
              {g === 'main' && (
                <button
                  className={`board-refresh${refreshing ? ' loading' : ''}`}
                  onClick={refresh}
                  disabled={refreshing}
                  title="重新拉一次这个榜，每次都是新的一批"
                >
                  <RefreshIcon />
                  {refreshing ? '换着…' : '换一批'}
                </button>
              )}
            </div>
          ))}

          {error && !data ? (
            <div className="empty-state"><p>{error}</p></div>
          ) : !data ? (
            <div className="loading">加载中...</div>
          ) : data.books.length === 0 ? (
            <div className="empty-state"><p>这个榜单暂时没有数据，请稍后再试</p></div>
          ) : (
            <>
              {data.desc && <p className="board-desc">{data.desc}</p>}
              {/* key 跟着批次走，换一批时整块重挂一次，触发淡入动画 */}
              <div className="book-grid board-fade" key={fadeKey}>
                {data.books.map((b, i) => (
                  <div key={b.id} className="rank-card">
                    <span className={`rank-badge${i < 3 ? ' top' : ''}`}>{i + 1}</span>
                    <BookCard book={b} extra={readCountText(b.readCount)} />
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
