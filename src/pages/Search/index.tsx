import { useMemo, useState, useCallback, useEffect } from 'react';
import BookCard from '@/components/BookCard';
import InlineLoading from '@/components/InlineLoading';
import * as api from '@/services/api';
import type { Book } from '@/types';

// 从搜索结果点进书再退回来时，关键词和结果都还在（页面切走会卸载组件）
const SEARCH_CACHE_KEY = 'fanqie.search.v2';

type SearchCache = { query: string; books: Book[] };

function readCache(): SearchCache {
  try {
    const raw = JSON.parse(sessionStorage.getItem(SEARCH_CACHE_KEY) || 'null');
    if (!raw || !Array.isArray(raw.books)) return { query: '', books: [] };
    return { query: String(raw.query || ''), books: raw.books as Book[] };
  } catch {
    return { query: '', books: [] };
  }
}

function writeCache(query: string, books: Book[]) {
  try {
    sessionStorage.setItem(SEARCH_CACHE_KEY, JSON.stringify({ query, books }));
  } catch {
    /* 存不下就算了 */
  }
}

export default function Search() {
  const [query, setQuery] = useState('');
  const [books, setBooks] = useState<Book[]>([]);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);

  // 回到这一页先把上次的结果摆回来
  useEffect(() => {
    const cached = readCache();
    if (!cached.query) return;
    setQuery(cached.query);
    setBooks(cached.books);
    setSearched(true);
  }, []);

  const doSearch = useCallback(async () => {
    const q = query.trim();
    if (!q) return;
    setLoading(true);
    setSearched(true);
    const res = await api.search(q, 0);
    setBooks(res.books);
    setLoading(false);
    writeCache(q, res.books);
  }, [query]);

  // 按类型分组：短剧 / 听书 / 漫画 / 书籍
  const groups = useMemo(() => {
    const drama: Book[] = [];
    const audio: Book[] = [];
    const comic: Book[] = [];
    const plain: Book[] = [];
    for (const b of books) {
      if (b.drama) drama.push(b);
      else if (b.audio) audio.push(b);
      else if (b.comic) comic.push(b);
      else plain.push(b);
    }
    return [
      { key: 'drama', label: '短剧', items: drama },
      { key: 'audio', label: '听书', items: audio },
      { key: 'comic', label: '漫画', items: comic },
      { key: 'book', label: '书籍', items: plain },
    ].filter((g) => g.items.length > 0);
  }, [books]);

  return (
    <div>
      <h1 className="page-title">搜索</h1>

      <div className="search-bar">
        <input
          placeholder="输入书名或作者..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && doSearch()}
        />
        <button onClick={doSearch}>搜索</button>
      </div>

      {loading ? (
        <div className="loading">
          <InlineLoading text="正在搜索…" />
        </div>
      ) : groups.length > 0 ? (
        groups.map((g) => (
          <section key={g.key} className="search-group">
            <h2 className="search-group-title">{g.label}</h2>
            <div className="book-grid">
              {g.items.map((book) => (
                <BookCard key={book.id} book={book} />
              ))}
            </div>
          </section>
        ))
      ) : searched ? (
        <div className="empty-state">
          <p>未找到相关书籍</p>
        </div>
      ) : (
        <div className="empty-state">
          <p>搜索你想看的小说</p>
        </div>
      )}
    </div>
  );
}
