import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CaretRightOutlined,
  CheckOutlined,
  CloseOutlined,
  DownOutlined,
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
import { formatEtaShort, formatDownloadSpeed } from '@/services/downloadMetrics';
import { useDramaDownloads } from '@/stores/dramaDownloads';
import { useAudioDownloads } from '@/stores/audioDownloads';
import { useOfflineDownloads } from '@/stores/offlineDownloads';
import '@/styles/download-tasks.css';
import { imageSrc } from '@/utils/image';

interface DownloadTasksProps {
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
}

export default function DownloadTasks({ open, onToggle, onOpen }: DownloadTasksProps) {
  const dramaJobs = useDramaDownloads((s) => s.jobs);
  const audioJobs = useAudioDownloads((s) => s.jobs);
  const offlineJobs = useOfflineDownloads((s) => s.jobs);
  const nav = useNavigate();

  const rows = useMemo(
    () => buildDownloadRows(dramaJobs, audioJobs, offlineJobs),
    [dramaJobs, audioJobs, offlineJobs],
  );

  if (rows.length === 0) return null;
  const active = rows.filter(isRowActive).length;
  const paused = rows.filter((row) => row.state === 'paused').length;
  const failed = rows.filter((row) => rowNeedsRetry(row) && !isRowActive(row)).length;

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

  const actionsFor = (row: DownloadRow) => {
    const pause = () => {
      if (row.kind === 'drama') useDramaDownloads.getState().pause(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().pause(row.job.key);
      else void useOfflineDownloads.getState().cancel(row.job.bookId);
    };
    const resume = () => {
      onOpen();
      if (row.kind === 'drama') useDramaDownloads.getState().resume(row.job.seriesId);
      else if (row.kind === 'audio') useAudioDownloads.getState().resume(row.job.key);
      else void useOfflineDownloads.getState().resume(row.job.bookId);
    };
    const retry = () => {
      onOpen();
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
    return { pause, resume, retry, stop, remove };
  };

  return (
    <section className={`sidebar-recent sidebar-downloads${open ? ' open' : ''}`} aria-label="下载任务">
      <button
        type="button"
        className="sidebar-recent-toggle"
        aria-expanded={open}
        title="下载任务"
        onClick={onToggle}
      >
        <DownloadOutlined />
        <span>下载任务</span>
        {(active > 0 || failed > 0 || paused > 0) && (
          <span className="sidebar-recent-count">
            {active > 0 ? active : failed > 0 ? failed : paused}
          </span>
        )}
        <DownOutlined className="sidebar-recent-arrow" />
      </button>
      {open && (
        <div className="sidebar-recent-body">
          <div className="sidebar-downloads-list">
            {DOWNLOAD_GROUP_ORDER.map((group: DownloadGroup) => {
              const groupRows = rows.filter((row) => row.kind === group);
              if (!groupRows.length) return null;
              return (
                <div className="sidebar-download-group" key={group}>
                  <div className="sidebar-download-group-title">
                    <span>{DOWNLOAD_GROUP_LABEL[group]}</span>
                    <em>{groupRows.length}</em>
                  </div>
                  {groupRows.map((row) => {
                    const busy = isRowActive(row);
                    const state = row.state;
                    const progress = Math.round(rowProgress(row));
                    const detail = rowDetail(row);
                    const speed = formatDownloadSpeed(rowSpeedBps(row));
                    const eta = formatEtaShort(rowEtaSec(row));
                    const needsRetry = rowNeedsRetry(row);
                    const retryCount = rowRetryCount(row);
                    const { pause, resume, retry, stop, remove } = actionsFor(row);
                    return (
                      <div className={`sidebar-download-row ${state}`} key={row.key}>
                        <button
                          type="button"
                          className="sidebar-recent-item sidebar-download-main"
                          title={`${row.title} · ${detail}`}
                          onClick={() => openRow(row)}
                        >
                          <span className="sidebar-recent-cover" aria-hidden>
                            <span>{row.title.slice(0, 1) || (row.kind === 'drama' ? '剧' : '书')}</span>
                            {row.cover && (
                              <img
                                src={imageSrc(row.cover)}
                                alt=""
                                loading="lazy"
                                draggable={false}
                                onError={(e) => {
                                  e.currentTarget.style.display = 'none';
                                }}
                              />
                            )}
                          </span>
                          <span className="sidebar-recent-meta">
                            <span className="sidebar-recent-name-row">
                              <span className="sidebar-recent-name">{row.title}</span>
                              <i className={`sidebar-download-kind kind-${row.kind}`}>{rowCategoryLabel(row)}</i>
                            </span>
                            <span className="sidebar-recent-sub">
                              {busy ? <LoadingOutlined /> : state === 'done' && !needsRetry ? <CheckOutlined /> : needsRetry ? <WarningOutlined /> : <PauseOutlined />}
                              {detail}
                            </span>
                            {(speed || eta) && busy && (
                              <span className="sidebar-download-rate">
                                {speed}{speed && eta ? ' · ' : ''}{eta ? `剩 ${eta}` : ''}
                              </span>
                            )}
                          </span>
                        </button>
                        <div className="sidebar-download-side">
                          <span className="sidebar-download-percent">{progress}%</span>
                          <span className="sidebar-download-track" aria-hidden>
                            <i style={{ width: `${progress}%` }} />
                          </span>
                          <span className="sidebar-download-actions">
                            {busy && (
                              <button
                                type="button"
                                title="暂停下载"
                                aria-label={`暂停 ${row.title}`}
                                onClick={pause}
                              >
                                <PauseOutlined />
                              </button>
                            )}
                            {state === 'paused' && (
                              <button
                                type="button"
                                title="继续下载"
                                aria-label={`继续 ${row.title}`}
                                onClick={resume}
                              >
                                <CaretRightOutlined />
                              </button>
                            )}
                            {!busy && needsRetry && (
                              <button
                                type="button"
                                title={retryCount > 0 ? `重试失败（${retryCount}）` : '恢复下载'}
                                aria-label={`重试 ${row.title}`}
                                onClick={retry}
                              >
                                <ReloadOutlined />
                              </button>
                            )}
                            {busy ? (
                              <button
                                type="button"
                                title="停止后续下载"
                                aria-label={`停止 ${row.title}`}
                                onClick={stop}
                              >
                                <CloseOutlined />
                              </button>
                            ) : (
                              <button
                                type="button"
                                title="从列表移除"
                                aria-label={`移除 ${row.title}`}
                                onClick={remove}
                              >
                                <CloseOutlined />
                              </button>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
          <button type="button" className="sidebar-recent-all" onClick={() => nav('/downloads')}>
            打开下载页
          </button>
        </div>
      )}
    </section>
  );
}
