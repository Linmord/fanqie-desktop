import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ReloadOutlined, SyncOutlined } from '@ant-design/icons';
import { useBookshelf } from '@/stores/bookshelf';
import { useAccount } from '@/stores/account';
import * as api from '@/services/api';
import type { BookshelfItem } from '@/types';

type Tab = 'shelf' | 'history';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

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

export default function Bookshelf() {
  const { items, loading, syncing, load, sync, remove } = useBookshelf();
  const { user, openLogin } = useAccount();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  // 选项卡放在 URL 里，刷新和分享都能停在同一个位置
  const tab: Tab = params.get('tab') === 'history' ? 'history' : 'shelf';
  const setTab = (next: Tab) =>
    setParams(next === 'shelf' ? {} : { tab: next }, { replace: true });

  const [hist, setHist] = useState<BookshelfItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histErr, setHistErr] = useState('');
  const [histReady, setHistReady] = useState(false);
  // 刚同步过的 60 秒内来回切选项卡不再重拉（历史 507 本要好几秒）
  const histFreshAt = useRef(0);
  const shelfFreshAt = useRef(0);

  useEffect(() => {
    load();
  }, [load]);

  const syncHistory = useCallback((force = false) => {
    if (!user) {
      setHist([]);
      setHistReady(true);
      return;
    }
    if (!force && histFreshAt.current && Date.now() - histFreshAt.current < 60000) return;
    setHistLoading(true);
    setHistErr('');
    api
      .history()
      .then((list) => {
        setHist(list);
        setHistReady(true);
        histFreshAt.current = Date.now();
      })
      .catch((e) => setHistErr(errText(e)))
      .finally(() => setHistLoading(false));
  }, [user]);

  // 首次进入由 load() 负责拉书架（内部已含云同步），这里只处理之后的切换
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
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
          <SyncOutlined spin={syncing} />
          {syncing ? '同步中…' : '已与番茄账号同步'}
        </button>
      ) : (
        <button className="shelf-sync" onClick={openLogin}>
          登录后与番茄小说 App 同步书架
        </button>
      )}
    </div>
  );

  const historyHeader = (
    <div className="shelf-header">
      <h1 className="page-title">历史阅读</h1>
      {user && (
        <button className="shelf-sync" onClick={() => syncHistory(true)} disabled={histLoading}>
          <ReloadOutlined spin={histLoading} />
          {histLoading ? '同步中…' : '重新同步'}
        </button>
      )}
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
        历史{hist.length > 0 && <span className="tab-count">{hist.length}</span>}
      </button>
    </div>
  );

  // ---------- 历史 ----------
  if (tab === 'history') {
    return (
      <div>
        {historyHeader}
        {tabs}
        {histErr && <div className="login-hint error">{histErr}</div>}
        {!user ? (
          <div className="empty-state">
            <p>登录后可以看到最近在读的书</p>
            <p>这里的数据来自番茄账号的阅读历史，按阅读时间倒序</p>
            <button className="btn-primary" onClick={openLogin} style={{ marginTop: 12 }}>
              登录番茄账号
            </button>
          </div>
        ) : !histReady && histLoading ? (
          <div className="loading">加载中...</div>
        ) : hist.length === 0 ? (
          <div className="empty-state">
            <p>还没有阅读记录</p>
            <p>在番茄小说或本客户端里打开过的书都会出现在这里，包括没加入书架、只点开过封面的</p>
          </div>
        ) : (
          <div className="book-grid">
            {hist.map((item) => (
              <div
                key={item.book.id}
                className="book-card bookshelf-card"
                onClick={() => {
                  if (item.lastReadChapterId) nav(`/reader/${item.book.id}/${item.lastReadChapterId}`);
                  else nav(`/book/${item.book.id}`);
                }}
              >
                <img
                  className="book-cover"
                  src={item.book.cover || undefined}
                  alt={item.book.title}
                  onError={(e) => {
                    (e.target as HTMLImageElement).style.display = 'none';
                  }}
                />
                <div className="book-title" title={item.book.title}>{item.book.title}</div>
                <div className="book-author">{item.book.author}</div>
                <div className={`bookshelf-progress${item.lastReadChapterTitle ? '' : ' cover-only'}`}>
                  {item.lastReadChapterTitle ? `读到：${item.lastReadChapterTitle}` : '书封页'}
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
  if (loading) return <div className="loading">加载中...</div>;

  return (
    <div>
      {shelfHeader}
      {tabs}
      {items.length === 0 ? (
        <div className="empty-state">
          <p>书架空空如也</p>
          <p>去发现或搜索页面添加喜欢的书籍吧</p>
        </div>
      ) : (
        <div className="book-grid">
          {items.map((item) => (
            <div
              key={item.book.id}
              className="book-card bookshelf-card"
              onClick={() => {
                if (item.lastReadChapterId) {
                  nav(`/reader/${item.book.id}/${item.lastReadChapterId}`);
                } else {
                  nav(`/book/${item.book.id}`);
                }
              }}
            >
              <button
                className="bookshelf-remove"
                onClick={(e) => {
                  e.stopPropagation();
                  remove(item.book.id);
                }}
              >
                ×
              </button>
              <img
                className="book-cover"
                src={item.book.cover || undefined}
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
              {!item.lastReadChapterTitle && item.progress > 0 && (
                <div className="bookshelf-progress">已读 {Math.round(item.progress * 100)}%</div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
