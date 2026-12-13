import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ConfigProvider, Drawer, Select } from 'antd';
import { CloudDownloadOutlined, DeleteOutlined } from '@ant-design/icons';
import type { Chapter, OfflineItem } from '@/types';
import * as api from '@/services/api';
import InlineLoading from '@/components/InlineLoading';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { toastError } from '@/utils/toast';
import { readerAntdTheme, readerPopupStyle, readerThemeVars } from './readerTheme';

interface Props {
  open: boolean;
  onClose: () => void;
  bookId: string;
  bookTitle: string;
  cover?: string;
  chapters: Chapter[];
  /** 缓存进度变化后通知外面刷新目录里的勾 */
  onCachedChange: () => void;
}

const RANGE_OPTIONS = 50;

/**
 * 正文页的离线缓存面板：自己挑「从哪章到哪章」，别的地方不再猜整本。
 * 下载期间显示「已缓存 x / 全书 y 章」，漫画再加一句图进度。
 */
export default function OfflineCachePanel({
  open, onClose, bookId, bookTitle, cover, chapters, onCachedChange,
}: Props) {
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const popupStyle = useMemo(() => readerPopupStyle(themeVars), [themeVars]);
  const [offline, setOffline] = useState<OfflineItem | null>(null);
  const [from, setFrom] = useState<string>('');
  const [to, setTo] = useState<string>('');
  const [starting, setStarting] = useState(false);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(() => {
    api.offlineStatus(bookId).then(setOffline).catch(() => undefined);
  }, [bookId]);

  // 打开时读一次当前状态；默认选中全书前 RANGE_OPTIONS 章
  useEffect(() => {
    if (!open) return;
    refresh();
    setFrom((v) => v || chapters[0]?.id || '');
    setTo((v) => v || chapters[Math.min(chapters.length, RANGE_OPTIONS) - 1]?.id || '');
  }, [open, refresh, chapters]);

  // 下载中每 1.2s 拉一次进度
  useEffect(() => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    if (offline?.state !== 'downloading') return;
    timer.current = window.setInterval(refresh, 1200);
    return () => {
      if (timer.current) window.clearInterval(timer.current);
    };
  }, [offline?.state, refresh]);

  const start = useCallback(() => {
    if (!bookId) return;
    setStarting(true);
    api
      .offlineDownload(bookId, bookTitle, { from, to, cover: cover || '' })
      .then((it) => {
        setOffline(it);
        refresh();
      })
      .catch((e) => toastError(e, '开始下载失败'))
      .finally(() => setStarting(false));
  }, [bookId, bookTitle, from, to, cover, refresh]);

  const cancel = useCallback(() => {
    api.offlineCancel(bookId).then(setOffline).catch(() => undefined);
  }, [bookId]);

  const remove = useCallback(() => {
    api
      .offlineRemove(bookId)
      .then(() => {
        setOffline(null);
        onCachedChange();
      })
      .catch((e) => toastError(e, '删除离线缓存失败'));
  }, [bookId, onCachedChange]);

  // 缓存写盘后目录的勾要跟着变，下载完通知一次
  useEffect(() => {
    if (offline?.state === 'done') onCachedChange();
  }, [offline?.state, offline?.cached, onCachedChange]);

  const chapterOptions = useMemo(
    () => chapters.map((c, i) => ({ value: c.id, label: `${i + 1}. ${c.title}` })),
    [chapters],
  );

  const chapters_ = offline?.chapters || offline?.total || chapters.length;
  const cached = offline?.cached ?? 0;

  const drawer = (
    <Drawer
      title="离线缓存"
      placement="right"
      width={360}
      open={open}
      onClose={onClose}
      maskClosable
      destroyOnClose={false}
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
      <div className="cache-panel">
        <p className="cache-tip">选一段章节存到本地，断网也能接着看。漫画会连图片一起下。</p>

        <label className="cache-field">
          <span>从</span>
          <Select
            showSearch
            optionFilterProp="label"
            value={from || undefined}
            onChange={setFrom}
            options={chapterOptions}
            popupClassName="reader-select-popup"
            styles={{ popup: { root: popupStyle } }}
            placeholder="选择起始章节"
          />
        </label>
        <label className="cache-field">
          <span>到</span>
          <Select
            showSearch
            optionFilterProp="label"
            value={to || undefined}
            onChange={setTo}
            options={chapterOptions}
            popupClassName="reader-select-popup"
            styles={{ popup: { root: popupStyle } }}
            placeholder="选择结束章节"
          />
        </label>

        {offline && (
          <div className="cache-stat">
            已缓存 {cached} / {chapters_} 章
            {offline.comic && (offline.images || 0) > 0
              ? ` · 图 ${offline.imagesDone || 0}/${offline.images}`
              : ''}
          </div>
        )}

        <div className="cache-actions">
          {offline?.state === 'downloading' ? (
            <button className="btn-secondary" onClick={cancel}>
              <InlineLoading inline text="缓存中…" extra={`${offline.done}/${offline.total}`} />
            </button>
          ) : (
            <button className="btn-primary" onClick={start} disabled={starting || !from || !to}>
              <CloudDownloadOutlined /> {starting ? '准备中…' : '开始缓存'}
            </button>
          )}
          {offline && offline.state !== 'downloading' && cached > 0 && (
            <button className="btn-secondary" onClick={remove} title="删掉这本书的本地缓存">
              <DeleteOutlined /> 清除缓存
            </button>
          )}
        </div>

        {offline?.state === 'error' && offline.error && (
          <p className="cache-err">{offline.error}</p>
        )}
      </div>
    </Drawer>
  );

  return <ConfigProvider theme={antdReaderTheme}>{drawer}</ConfigProvider>;
}
