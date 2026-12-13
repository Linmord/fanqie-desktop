import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Drawer, Input, theme as antdTheme } from 'antd';
import { CheckCircleFilled, CloseOutlined, LockOutlined } from '@ant-design/icons';
import type { Bookmark, Chapter, ComicMode } from '@/types';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { readerThemeVars } from './readerTheme';

interface Props {
  open: boolean;
  onClose: () => void;
  bookTitle: string;
  chapters: Chapter[];
  currentId: string;
  onSelect: (chapter: Chapter) => void;
  /** macOS 非全屏时，抽屉顶部要让开红绿灯 */
  topInset: boolean;
  bookmarks: Bookmark[];
  onSelectBookmark: (b: Bookmark) => void;
  onRemoveBookmark: (b: Bookmark) => void;
  /** 正文已在本地缓存的章节 id，行尾打勾提示（离线也能读的章） */
  cachedIds?: Set<string>;
  /** 当前漫画阅读模式（vertical=竖 / manga=横 / normal=普通），目录页展示与切换 */
  comicMode?: ComicMode;
  onComicModeChange?: (m: ComicMode) => void;
}

const ROW = 40;

/** 阅读页左侧目录与书签。几千章的书只渲染视口附近的行 */
export default function TocDrawer({
  open, onClose, bookTitle, chapters, currentId, onSelect, topInset, bookmarks, onSelectBookmark, onRemoveBookmark,
  cachedIds, comicMode, onComicModeChange,
}: Props) {
  const isComic = !!comicMode;
  const [tab, setTab] = useState<'toc' | 'marks'>('toc');
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const listRef = useRef<HTMLDivElement>(null);
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => ({
    algorithm: themeVars.colorScheme === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: themeVars['--accent'],
      colorInfo: themeVars['--accent'],
      colorText: themeVars['--text-primary'],
      colorTextHeading: themeVars['--text-primary'],
      colorTextSecondary: themeVars['--text-secondary'],
      colorTextQuaternary: themeVars['--text-secondary'],
      colorTextPlaceholder: themeVars['--text-secondary'],
      colorIcon: themeVars['--text-secondary'],
      colorIconHover: themeVars['--text-primary'],
      colorBgBase: themeVars['--bg-primary'],
      colorBgContainer: themeVars['--bg-secondary'],
      colorBorder: themeVars['--border'],
      colorBorderSecondary: themeVars['--border'],
    },
  }), [themeVars]);

  // 关键字匹配章节名；纯数字同时匹配章节序号，回车直接跳过去
  const list = useMemo(() => {
    const q = query.trim();
    const all = chapters.map((c, i) => ({ c, n: i + 1 }));
    if (!q) return all;
    return all.filter(({ c, n }) => c.title.includes(q) || String(n) === q);
  }, [chapters, query]);

  // 打开时回到目录页、清空搜索，并把当前章滚到列表中间
  useEffect(() => {
    if (!open) return;
    setTab('toc');
    setQuery('');
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      setHeight(el.clientHeight);
      const i = chapters.findIndex((c) => c.id === currentId);
      el.scrollTop = Math.max(0, i * ROW - el.clientHeight / 2 + ROW / 2);
      setScrollTop(el.scrollTop);
    });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = Math.max(0, Math.floor(scrollTop / ROW) - 10);
  const end = Math.min(list.length, Math.ceil((scrollTop + height) / ROW) + 10);

  const pick = (c: Chapter) => {
    onSelect(c);
    onClose();
  };

  return (
    <ConfigProvider theme={antdReaderTheme}>
      <Drawer
        open={open}
        onClose={onClose}
        placement="left"
        width={340}
        className={`toc-drawer${topInset ? ' inset' : ''}`}
        title={<span className="toc-title" style={{ color: themeVars['--text-primary'] }}>{bookTitle || '目录'}</span>}
        extra={
          <div className="toc-tabs">
            <button className={tab === 'toc' ? 'active' : ''} onClick={() => setTab('toc')}>目录</button>
            <button className={tab === 'marks' ? 'active' : ''} onClick={() => setTab('marks')}>
              书签{bookmarks.length ? ` ${bookmarks.length}` : ''}
            </button>
          </div>
        }
        closable={false}
        styles={{
          content: {
            ...themeVars,
            background: themeVars['--bg-primary'],
            color: themeVars['--text-primary'],
          },
          header: {
            background: themeVars['--bg-primary'],
            color: themeVars['--text-primary'],
            borderBottomColor: themeVars['--border'],
          },
          body: {
            background: themeVars['--bg-primary'],
            color: themeVars['--text-primary'],
          },
        }}
      >
        {tab === 'marks' ? (
          <div className="bm-list">
            {bookmarks.length === 0 ? (
              <div className="toc-empty">还没有书签<br />阅读时按 B 或点顶栏的书签按钮添加</div>
            ) : bookmarks.map((b) => (
              <div
                key={`${b.chapterId}:${b.para}`}
                className="bm-item"
                role="button"
                onClick={() => {
                  onSelectBookmark(b);
                  onClose();
                }}
              >
                <div className="bm-chapter">{b.chapterTitle}</div>
                <div className="bm-excerpt">{b.excerpt || '章首'}</div>
                <button
                  className="bm-remove"
                  title="删除书签"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveBookmark(b);
                  }}
                >
                  <CloseOutlined />
                </button>
              </div>
            ))}
          </div>
        ) : (<>
        <div className="toc-search">
          <Input
            allowClear
            placeholder={`共 ${chapters.length} 章，搜索章节名或输入序号`}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (listRef.current) listRef.current.scrollTop = 0;
              setScrollTop(0);
            }}
            onPressEnter={() => list[0] && pick(list[0].c)}
          />
          {isComic && (
            <div className="toc-mode">
              <span className="toc-mode-label">阅读模式</span>
              <div className="toc-mode-seg">
                {([
                  { value: 'vertical', label: '竖' },
                  { value: 'manga', label: '横' },
                  { value: 'normal', label: '普通' },
                ] as { value: ComicMode; label: string }[]).map((m) => (
                  <button
                    key={m.value}
                    className={comicMode === m.value ? ' active' : ''}
                    onClick={() => onComicModeChange?.(m.value)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
        <div className="toc-list" ref={listRef} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          {list.length === 0 ? (
            <div className="toc-empty">没有匹配的章节</div>
          ) : (
            <div style={{ height: list.length * ROW, position: 'relative' }}>
              {list.slice(start, end).map(({ c }, k) => (
                <button
                  key={c.id}
                  className={`toc-item${c.id === currentId ? ' active' : ''}`}
                  style={{ top: (start + k) * ROW, height: ROW }}
                  onClick={() => pick(c)}
                >
                  <span className="toc-name">{c.title}</span>
                  {cachedIds?.has(c.id) && <CheckCircleFilled className="toc-cached" title="已缓存，断网也能读" />}
                  {c.isVip && <LockOutlined className="toc-lock" />}
                </button>
              ))}
            </div>
          )}
        </div>
        </>)}
      </Drawer>
    </ConfigProvider>
  );
}
