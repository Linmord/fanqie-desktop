import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeftOutlined, CloudDownloadOutlined, DeleteOutlined } from '@ant-design/icons';
import * as api from '@/services/api';
import { loadCatalog, peekCatalog } from '@/services/catalog';
import { useBookshelf } from '@/stores/bookshelf';
import type { Book, Chapter, OfflineItem } from '@/types';

const errText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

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
  const { isInShelf, add, remove } = useBookshelf();

  const [book, setBook] = useState<Book | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState<OfflineItem | null>(null);
  const [offlineErr, setOfflineErr] = useState('');
  const [starting, setStarting] = useState(false);
  // 下载在网关后台跑，这里靠轮询拿进度，页面关掉也不影响下载
  const timer = useRef<number>(0);

  const inShelf = id ? isInShelf(id) : false;
  const contentRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!id) return;
    let alive = true;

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
    }

    return () => {
      alive = false;
    };
  }, [id]);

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

  const poll = useCallback(() => {
    if (!id || !api.canOffline) return;
    window.clearInterval(timer.current);
    timer.current = window.setInterval(() => {
      api
        .offlineStatus(id)
        .then((it) => {
          setOffline(it);
          if (!it || it.state !== 'downloading') window.clearInterval(timer.current);
        })
        .catch(() => window.clearInterval(timer.current));
    }, 1200);
  }, [id]);

  useEffect(() => () => window.clearInterval(timer.current), []);
  // 进页面时如果这本书正在下载，接着显示进度
  useEffect(() => {
    if (book && offline && offline.state === 'downloading') poll();
  }, [book, offline, poll]);

  // 站内来过就能后退，直接开链接进来的就退到发现页
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx;
    if (typeof idx === 'number' && idx > 0) nav(-1);
    else nav('/');
  };

  const startOffline = useCallback(() => {
    if (!book) return;
    setOfflineErr('');
    setStarting(true);
    api
      .offlineDownload(book.id, book.title)
      .then((it) => {
        setOffline(it);
        poll();
      })
      .catch((e) => setOfflineErr(errText(e)))
      .finally(() => setStarting(false));
  }, [book, poll]);

  const cancelOffline = useCallback(() => {
    if (!book) return;
    api
      .offlineCancel(book.id)
      .then(setOffline)
      .catch((e) => setOfflineErr(errText(e)));
  }, [book]);

  const removeOffline = useCallback(() => {
    if (!book) return;
    api
      .offlineRemove(book.id)
      .then(() => setOffline(null))
      .catch((e) => setOfflineErr(errText(e)));
  }, [book]);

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
    return (
      <div ref={contentRef}>
        {backBar}
        <div className="empty-state"><p>书籍不存在</p></div>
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
    if (!offline) {
      return (
        <button className="btn-secondary" onClick={startOffline} disabled={starting || chapters.length === 0}>
          <CloudDownloadOutlined /> {starting ? '准备中…' : '下载离线'}
        </button>
      );
    }
    if (offline.state === 'downloading') {
      return (
        <button className="btn-secondary offline-progress" onClick={cancelOffline} title="点击暂停">
          <span className="offline-bar">
            <span className="offline-bar-fill" style={{ width: `${offline.percent}%` }} />
          </span>
          <span className="offline-text">
            {offline.done} / {offline.total} 章
          </span>
        </button>
      );
    }
    return (
      <span className="offline-done-wrap">
        <button
          className="btn-secondary offline-done"
          onClick={offline.state === 'done' ? removeOffline : startOffline}
          title={offline.state === 'done' ? '删除离线文件' : '继续下载'}
        >
          {offline.state === 'done' ? <DeleteOutlined /> : <CloudDownloadOutlined />}
          {offline.state === 'done'
            ? `${STATE_TEXT.done} ${offline.done} 章`
            : `${STATE_TEXT[offline.state]}，点此继续`}
        </button>
      </span>
    );
  })();

  return (
    <div ref={contentRef}>
      {backBar}
      <div className="detail-header">
        <img className="detail-cover" src={book.cover || undefined} alt={book.title} />
        <div className="detail-info">
          <h1 className="detail-title">{book.title}</h1>
          <div className="detail-meta">
            <span>{book.author}</span>
            <span>{book.category}</span>
            <span>{book.status}</span>
            {book.wordCount > 0 && (
              <span>{(book.wordCount / 10000).toFixed(1)}万字</span>
            )}
          </div>
          <p className="detail-desc">{book.description}</p>
          <div className="detail-actions">
            <button className="btn-primary" onClick={startReading}>
              开始阅读
            </button>
            <button
              className="btn-secondary"
              onClick={() => inShelf ? remove(book.id) : add(book)}
            >
              {inShelf ? '移出书架' : '加入书架'}
            </button>
            {offlineButton}
          </div>
          {offline?.state === 'done' && offline.failed > 0 && (
            <p className="offline-hint">
              {offline.failed} 章没取到正文（多半是会员章节），其余已保存在本地
            </p>
          )}
          {offline?.state === 'error' && offline.error && (
            <p className="offline-hint error">{offline.error}</p>
          )}
          {offlineErr && <p className="offline-hint error">{offlineErr}</p>}
        </div>
      </div>

      <h2 className="section-title">目录（{chapters.length}章）</h2>
      <ul className="chapter-list">
        {chapters.map((ch) => (
          <li
            key={ch.id}
            className="chapter-item"
            onClick={() => nav(`/reader/${book.id}/${ch.id}`)}
          >
            {ch.title}
            {ch.isVip && <span style={{ color: 'var(--accent)', marginLeft: 6, fontSize: 11 }}>VIP</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
