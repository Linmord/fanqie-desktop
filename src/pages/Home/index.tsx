import { useCallback, useEffect, useRef, useState } from 'react';
import BookCard from '@/components/BookCard';
import * as api from '@/services/api';
import type { Book, RankBoardMeta } from '@/types';

// 榜单目录由后端给（名称与说明都来自 App 侧的 cell 元信息），前端只保留分组渲染规则。
const GROUP_LABEL: Record<string, string> = { main: '官方榜', pick: '男频女频' };

// 榜单页先用上次的结果秒开，后台再刷新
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

// round 每加一次就重拉一遍：和「切走再切回来」走的是同一段逻辑（重新挂载 + useEffect）。
function Board({ board, round, onSettled }: { board: RankBoardMeta; round: number; onSettled: () => void }) {
  const [books, setBooks] = useState<Book[]>(() => readBoardCache(board.id));
  const [desc, setDesc] = useState(board.desc);
  const [loading, setLoading] = useState(books.length === 0);
  const [error, setError] = useState('');
  // 数据真正换掉时再 +1，动画跟着新内容走
  const [fadeKey, setFadeKey] = useState(0);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  useEffect(() => {
    let cancelled = false;
    setError('');
    setLoading(true);
    api
      .rankBoard(board.id, board.id === 'random' ? 24 : 0)
      .then((res) => {
        if (cancelled) return;
        setBooks(res.books);
        setFadeKey((k) => k + 1);
        if (res.desc) setDesc(res.desc);
        try {
          localStorage.setItem(BOARD_CACHE_KEY + board.id, JSON.stringify(res.books.slice(0, 40)));
        } catch {
          /* 存不下就算了，只是少了秒开 */
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setError(e.message || '加载失败');
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          settled.current();
        }
      });
    return () => {
      cancelled = true;
    };
  }, [board.id, round]);

  if (loading && books.length === 0) return <div className="loading">加载中...</div>;
  if (error && books.length === 0) return <div className="empty-state"><p>{error}</p></div>;
  if (books.length === 0) {
    return <div className="empty-state"><p>这个榜单暂时没有数据，请稍后再试</p></div>;
  }
  return (
    <>
      {desc && <p className="board-desc">{desc}</p>}
      {/* key 跟着 round 走，换一批时整块重挂一次，触发淡入动画 */}
      <div className="book-grid board-fade" key={fadeKey}>
        {books.map((book, i) => (
          <div key={book.id} className="rank-card">
            <span className={`rank-badge${i < 3 ? ' top' : ''}`}>{i + 1}</span>
            <BookCard book={book} extra={readCountText(book.readCount)} />
          </div>
        ))}
      </div>
    </>
  );
}

export default function Home() {
  const [boards, setBoards] = useState<RankBoardMeta[]>([]);
  const [active, setActive] = useState('recommend');
  const [round, setRound] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [flash, setFlash] = useState('');

  useEffect(() => {
    api.rankBoards().then((list) => {
      if (list.length === 0) return;
      setBoards(list);
      // 首屏默认落在推荐榜
      setActive((cur) => (list.some((b) => b.id === cur) ? cur : 'recommend'));
    });
  }, []);

  const board = boards.find((b) => b.id === active);
  const groups = ['main', 'pick'].filter((g) =>
    boards.some((b) => b.group === g && b.id !== 'random'),
  );

  // 换一批：不切榜，只把 round 加一，让 Board 重跑一次请求（服务端每次都给新的一批）
  const refresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    setRound((r) => r + 1);
  }, [refreshing]);

  const settled = useCallback(() => {
    setRefreshing(false);
    setFlash('换了一批');
    window.setTimeout(() => setFlash(''), 1200);
  }, []);

  // 切榜时也重置刷新态，免得按钮卡在加载中
  const pick = useCallback((id: string) => {
    setActive(id);
    setRefreshing(false);
  }, []);

  const canRefresh = board && board.id !== 'random';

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
                    onClick={() => pick(b.id)}
                  >
                    {b.name}
                  </button>
                ))}
              {g === 'main' && (
                <button
                  className={`btn-secondary board-refresh${refreshing ? ' loading' : ''}`}
                  onClick={refresh}
                  disabled={!canRefresh || refreshing}
                  title="重新拉一次这个榜，每次都是新的一批"
                >
                  {refreshing ? '换着…' : '换一批'}
                </button>
              )}
            </div>
          ))}

          {flash && <span className="board-flash">{flash}</span>}

          {board && <Board key={board.id} board={board} round={round} onSettled={settled} />}
        </>
      )}
    </div>
  );
}
