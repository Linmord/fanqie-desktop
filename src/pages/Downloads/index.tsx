import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CaretRightOutlined,
  CheckCircleOutlined,
  CloseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  LoadingOutlined,
  PauseOutlined,
  ReloadOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  buildDownloadRows,
  DOWNLOAD_GROUP_LABEL,
  DOWNLOAD_GROUP_ORDER,
  isRowActive,
  rowCategoryLabel,
  rowDetail,
  rowEtaSec,
  rowNeedsRetry,
  rowProgress,
  rowRetryCount,
  rowSpeedBps,
  type DownloadGroup,
  type DownloadRow,
} from '@/services/downloadCenter';
import { formatEta, formatEtaShort, formatDownloadSpeed } from '@/services/downloadMetrics';
import { useDramaDownloads } from '@/stores/dramaDownloads';
import { useAudioDownloads } from '@/stores/audioDownloads';
import { useOfflineDownloads } from '@/stores/offlineDownloads';
import { imageSrc } from '@/utils/image';
import '@/styles/downloads.css';

type DownloadFilter = 'all' | 'active' | 'attention' | 'done';

const FILTERS: { id: DownloadFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '下载中' },
  { id: 'attention', label: '待恢复' },
  { id: 'done', label: '已完成' },
];

function filterRow(row: DownloadRow, filter: DownloadFilter): boolean {
  if (filter === 'all') return true;
  const active = isRowActive(row);
  const paused = isPausedRow(row);
  if (filter === 'active') return active || paused;
  if (filter === 'attention') return rowNeedsRetry(row) && !active && !paused;
  return row.state === 'done' && !rowNeedsRetry(row);
}

function isPausedRow(row: DownloadRow): boolean {
  return row.state === 'paused' || row.state === 'canceled';
}

function stateClass(row: DownloadRow): string {
  if (isRowActive(row)) return 'downloading';
  if (isPausedRow(row)) return 'paused';
  if (rowNeedsRetry(row)) return 'error';
  if (row.state === 'done') return 'done';
  return 'paused';
}

export default function Downloads() {
  const nav = useNavigate();
  const dramaJobs = useDramaDownloads((state) => state.jobs);
  const audioJobs = useAudioDownloads((state) => state.jobs);
  const offlineJobs = useOfflineDownloads((state) => state.jobs);
  const [filter, setFilter] = useState<DownloadFilter>('all');

  useEffect(() => {
    void useOfflineDownloads.getState().sync();
  }, []);

  const rows = useMemo(
    () => buildDownloadRows(dramaJobs, audioJobs, offlineJobs),
    [dramaJobs, audioJobs, offlineJobs],
  );
  const activeRows = rows.filter((row) => isRowActive(row));
  const pausedRows = rows.filter((row) => isPausedRow(row) && !isRowActive(row));
  const attentionRows = rows.filter(
    (row) => rowNeedsRetry(row) && !isRowActive(row) && !isPausedRow(row),
  );
  const doneRows = rows.filter((row) => row.state === 'done' && !rowNeedsRetry(row));
  const totalSpeed = activeRows.reduce((sum, row) => sum + rowSpeedBps(row), 0);
  const maxEta = activeRows.reduce((max, row) => Math.max(max, rowEtaSec(row)), 0);
  const visibleRows = rows.filter((row) => filterRow(row, filter));

  const openRow = (row: DownloadRow) => {
    if (row.kind === 'drama') {
      nav(`/drama/${encodeURIComponent(row.job.seriesId)}`);
      return;
    }
    if (row.kind === 'audio') {
      const chapter = row.job.chapters[row.job.nextIndex] || row.job.chapters[row.job.done];
      if (chapter && row.job.bookId) {
        nav(`/reader/${encodeURIComponent(row.job.bookId)}/${encodeURIComponent(chapter.id)}`);
      } else {
        nav(`/reader/${encodeURIComponent(row.job.bookId)}?listen=1`);
      }
      return;
    }
    nav(`/book/${encodeURIComponent(row.job.bookId)}`);
  };

  const renderRow = (row: DownloadRow) => {
    const progressValue = rowProgress(row);
    const progress = Math.round(progressValue);
    const progressLabel = progressValue > 0 && progressValue < 1
      ? `${progressValue.toFixed(1)}%`
      : `${progress}%`;
    const active = isRowActive(row);
    const needsRetry = rowNeedsRetry(row);
    const paused = !active && isPausedRow(row);
    const failed = !active && !paused && needsRetry;
    const speed = formatDownloadSpeed(rowSpeedBps(row));
    const eta = formatEtaShort(rowEtaSec(row));
    const detail = rowDetail(row);
    const retryCount = rowRetryCount(row);
    const quality = row.kind === 'drama'
      ? row.job.quality
      : row.kind === 'offline' && row.job.comic
        ? (row.job.comicQuality === 'low' ? '流畅 480p' : '原画')
        : '';
    const detailIcon = active
      ? <LoadingOutlined spin />
      : failed
        ? <WarningOutlined />
        : row.state === 'done'
          ? <CheckCircleOutlined />
          : <PauseOutlined />;
    const pause = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().pause(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().pause(row.job.key);
      else void useOfflineDownloads.getState().cancel(row.job.bookId);
    };
    const resume = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().resume(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().resume(row.job.key);
      else void useOfflineDownloads.getState().resume(row.job.bookId);
    };
    const retry = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().retry(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().retryFailed(row.job.key);
      else void useOfflineDownloads.getState().resume(row.job.bookId);
    };
    const stop = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().stop(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().stop(row.job.key);
      else void useOfflineDownloads.getState().cancel(row.job.bookId);
    };
    const remove = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().remove(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().remove(row.job.key);
      else void useOfflineDownloads.getState().remove(row.job.bookId);
    };
    return (
      <article className={`download-card ${stateClass(row)}`} key={row.key}>
        <button
          type="button"
          className="download-card-main"
          title={`${row.title} · ${detail}`}
          onClick={() => openRow(row)}
        >
          <span className="download-card-cover" aria-hidden>
            <span>{row.title.slice(0, 1) || '下'}</span>
            {row.cover && (
              <img
                src={imageSrc(row.cover)}
                alt=""
                loading="lazy"
                draggable={false}
                onError={(event) => {
                  event.currentTarget.style.display = 'none';
                }}
              />
            )}
          </span>
          <span className="download-card-copy">
            <span className="download-card-title-row">
              <strong className="download-card-title">{row.title}</strong>
              <span className={`download-kind-badge kind-${row.kind}`}>{rowCategoryLabel(row)}</span>
              {quality && <span className="download-quality-badge">{quality}</span>}
            </span>
            <span className="download-card-detail">
              {detailIcon}
              <span>{detail}</span>
            </span>
            <span className="download-card-meter-row">
              <span className="download-card-meter" aria-hidden>
                <i style={{ width: `${progressValue}%` }} />
              </span>
              <span className="download-card-percent">{progressLabel}</span>
              {(speed || eta) && active && (
                <span className="download-card-rate">
                  {speed}{speed && eta ? ' · ' : ''}{eta ? `剩余 ${eta}` : ''}
                </span>
              )}
            </span>
          </span>
        </button>
        <div className="download-card-actions">
          {active && (
            <>
              <button type="button" className="download-action-btn" onClick={pause} title="暂停下载">
                <PauseOutlined /> 暂停
              </button>
              <button type="button" className="download-action-btn danger" onClick={stop} title="停止后续下载">
                <CloseOutlined /> 停止
              </button>
            </>
          )}
          {paused && (
            <button type="button" className="download-action-btn primary" onClick={resume}>
              <CaretRightOutlined /> 继续
            </button>
          )}
          {failed && (
            <button type="button" className="download-action-btn primary" onClick={retry}>
              <ReloadOutlined /> {retryCount > 0 ? `重试 ${retryCount} 项` : '重试'}
            </button>
          )}
          {!active && !needsRetry && row.state === 'done' && (
            <button type="button" className="download-action-btn subtle" onClick={() => openRow(row)}>
              打开
            </button>
          )}
          {!active && (
            <button
              type="button"
              className="download-action-btn icon-only"
              onClick={remove}
              title="从列表移除"
              aria-label={`从列表移除 ${row.title}`}
            >
              <DeleteOutlined />
            </button>
          )}
        </div>
      </article>
    );
  };

  return (
    <div className="downloads-page">
      <header className="downloads-head">
        <div className="downloads-heading">
          <span className="downloads-head-icon" aria-hidden="true">
            <DownloadOutlined />
          </span>
          <div>
            <h1 className="downloads-title">下载管理</h1>
            <p className="downloads-subtitle">离线内容集中管理，下载完成随时随地看。</p>
          </div>
        </div>
        <button
          type="button"
          className="downloads-refresh"
          onClick={() => {
            void useOfflineDownloads.getState().sync();
          }}
          title="刷新离线状态"
        >
          <ReloadOutlined /> 刷新
        </button>
      </header>

      {activeRows.length > 0 && (
        <div className="downloads-live" aria-live="polite">
          <span className="downloads-live-dot" aria-hidden="true" />
          <strong>{activeRows.length} 项进行中</strong>
          {totalSpeed > 0 && <span>总速度 {formatDownloadSpeed(totalSpeed)}</span>}
          {maxEta > 0 ? <span>最长剩余 {formatEta(maxEta)}</span> : <span>正在估算剩余时间…</span>}
        </div>
      )}

      <div className="downloads-toolbar">
        <div className="downloads-tabs" role="tablist" aria-label="下载状态筛选">
          {FILTERS.map((item) => {
            const count = item.id === 'all'
              ? rows.length
              : item.id === 'active'
                ? activeRows.length + pausedRows.length
                : item.id === 'attention'
                  ? attentionRows.length
                  : doneRows.length;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id}
                className={`${filter === item.id ? 'active' : ''}${item.id === 'attention' && count > 0 ? ' has-attention' : ''}`}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
                <span>{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {visibleRows.length === 0 ? (
        <div className="downloads-empty">
          <div className="downloads-empty-art">
            <DownloadOutlined />
          </div>
          <h2>{rows.length === 0 ? '还没有下载任务' : '这个分类暂时没有任务'}</h2>
          <p>
            {rows.length === 0
              ? '短剧选集下载、听书缓存和正文/漫画离线下载都会汇总到这里。'
              : '切回“全部”可以查看其他状态的任务。'}
          </p>
          {rows.length === 0 && (
            <div className="downloads-empty-actions">
              <button type="button" className="btn-primary" onClick={() => nav('/')}>去发现内容</button>
              <button type="button" className="btn-secondary" onClick={() => nav('/bookshelf')}>打开书架</button>
            </div>
          )}
        </div>
      ) : (
        <div className="downloads-groups">
          {DOWNLOAD_GROUP_ORDER.map((group: DownloadGroup) => {
            const groupRows = visibleRows.filter((row) => row.kind === group);
            if (!groupRows.length) return null;
            return (
              <section className="downloads-group" key={group}>
                <div className="downloads-group-head">
                  <h2>{DOWNLOAD_GROUP_LABEL[group]}</h2>
                  <span>{groupRows.length} 项</span>
                </div>
                <div className="downloads-list">
                  {groupRows.map(renderRow)}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
