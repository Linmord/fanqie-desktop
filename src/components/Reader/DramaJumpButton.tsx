import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { dramaTimePoint } from '@/services/api';

/**
 * 正文右下角「剧」按钮：这本书有改编短剧时出现，点进播放器。
 *
 * 结论来自 dramaTimePoint(bookId)：
 *   data.video_cover_map 非空  或  data.match_video_id 非空  → 有改编剧
 * 跳转目标是 match_video_id，没有就取 video_cover_map 的第一个 key。
 * 请求失败一律当作「没有」，不 toast，不打断阅读。
 */

/** bookId → 视频 id（null = 确认没有）；命中就不再请求，请求失败不写缓存 */
const resolved = new Map<string, string | null>();
/** 同一本书并发问一次就够（StrictMode 下 effect 会跑两遍） */
const inflight = new Map<string, Promise<string | null>>();

interface TimePointBody {
  data?: unknown;
  match_video_id?: unknown;
  video_cover_map?: unknown;
}

/** 兼容 { code, data } 包装和裸对象两种形态，挑出要跳的视频 id */
export function pickDramaVideoId(raw: unknown): string | null {
  // 后端早期把 App 原文当字符串透传，先解一层，否则 typeof 不是 object 直接判空。
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const body = value as TimePointBody;
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as TimePointBody;

  const matched = typeof data.match_video_id === 'string' ? data.match_video_id.trim() : '';
  if (matched) return matched;

  const coverMap = data.video_cover_map;
  if (!coverMap || typeof coverMap !== 'object') return null;
  const entries = Object.entries(coverMap as Record<string, unknown>).filter(([k]) => k.trim() !== '');
  if (!entries.length) return null;
  // 有封面的那个优先，都空就按接口给的第一顺位
  const withCover = entries.find(([, v]) => typeof v === 'string' && v.trim() !== '');
  return (withCover || entries[0])[0];
}

function loadDramaVideoId(bookId: string): Promise<string | null> {
  const hit = resolved.get(bookId);
  if (hit !== undefined) return Promise.resolve(hit);
  const running = inflight.get(bookId);
  if (running) return running;
  const job = dramaTimePoint(bookId)
    .then((raw) => {
      const id = pickDramaVideoId(raw);
      resolved.set(bookId, id);
      return id;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(bookId);
    });
  inflight.set(bookId, job);
  return job;
}

// 颜色全走主题变量。父容器 .reader-fab-group 的 gap 是 10px，
// 这里补 2px 凑「听」「剧」之间 12px 的间距。
const FAB_CSS = `
.drama-jump-fab {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  margin-top: 2px;
  padding: 0;
  border-radius: 50%;
  border: 1px solid var(--reader-accent, var(--accent));
  background: var(--reader-bg, var(--bg-primary));
  background: color-mix(in srgb, var(--reader-bg, var(--bg-primary)) 72%, transparent);
  color: var(--reader-text, var(--text-primary));
  font-size: 16px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: border-width 160ms ease, background-color 160ms ease;
}
.drama-jump-fab:hover,
.drama-jump-fab:focus-visible {
  border-width: 2px;
  background: color-mix(in srgb, var(--reader-bg, var(--bg-primary)) 88%, transparent);
  outline: none;
}
.drama-jump-fab:active {
  transform: scale(0.96);
}
`;

export default function DramaJumpButton({ bookId }: { bookId: string }) {
  const nav = useNavigate();
  const [videoId, setVideoId] = useState<string | null>(() => resolved.get(bookId) ?? null);

  useEffect(() => {
    if (!bookId) {
      setVideoId(null);
      return;
    }
    const hit = resolved.get(bookId);
    if (hit !== undefined) {
      setVideoId(hit);
      return;
    }
    let alive = true;
    setVideoId(null);
    void loadDramaVideoId(bookId).then((id) => {
      if (alive) setVideoId(id);
    });
    return () => {
      alive = false;
    };
  }, [bookId]);

  if (!videoId) return null;

  return (
    <>
      <style>{FAB_CSS}</style>
      <button
        className="drama-jump-fab"
        title="观看短剧改编"
        aria-label="观看短剧改编"
        onClick={() => nav(`/drama/${encodeURIComponent(videoId)}`)}
      >
        <span>剧</span>
      </button>
    </>
  );
}
