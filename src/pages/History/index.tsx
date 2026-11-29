import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ReloadOutlined } from '@ant-design/icons';
import * as api from '@/services/api';
import { useAccount } from '@/stores/account';
import type { BookshelfItem } from '@/types';

/** 2026-11-29T18:29:14Z → 今天 18:29 / 昨天 18:29 / 11-27 18:29 / 2025-11-27 */
function whenText(iso: string): string {
  const t = Date.parse(iso);
  if (!t) return '';
  const d = new Date(t);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return `今天 ${hm}`;
  const y = new Date(now.getTime() - 86400000);
  if (d.toDateString() === y.toDateString()) return `昨天 ${hm}`;
  if (d.getFullYear() === now.getFullYear()) return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function History() {
  const { user, openLogin } = useAccount();
  const nav = useNavigate();
  const [items, setItems] = useState<BookshelfItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  const load = () => {
    if (!user) {
      setItems([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr('');
    api.history()
      .then(setItems)
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(load, [user]);

  if (!user) {
    return (
      <div>
        <div className="shelf-header">
          <h1 className="page-title">历史阅读</h1>
        </div>
        <div className="empty-state">
          <p>登录后可以看到最近在读的书</p>
          <p>这里的数据来自番茄账号的阅读历史，按阅读时间倒序</p>
          <button className="btn-primary" onClick={openLogin} style={{ marginTop: 12 }}>
            登录番茄账号
          </button>
        </div>
      </div>
    );
  }

  if (loading) return <div className="loading">加载中...</div>;

  return (
    <div>
      <div className="shelf-header">
        <h1 className="page-title">
          历史阅读{items.length > 0 && <span className="history-count">{items.length} 本</span>}
        </h1>
        <button className="shelf-sync" onClick={load}>
          <ReloadOutlined /> 刷新
        </button>
      </div>

      {err && <div className="login-hint error">{err}</div>}

      {items.length === 0 ? (
        <div className="empty-state">
          <p>还没有阅读记录</p>
          <p>在番茄小说或本客户端里打开过的书都会出现在这里，包括没加入书架、只点开过封面的</p>
        </div>
      ) : (
        <div className="book-grid">
          {items.map((item) => (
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
