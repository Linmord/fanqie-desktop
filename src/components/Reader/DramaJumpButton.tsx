import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { dramaProbe, dramaTimePoint } from '@/services/api';

/**
 * 正文右下角「剧」按钮：这本书确实有能播的改编短剧时才出现。
 *
 * 两道关：
 *   1. dramaTimePoint(bookId) 给出候选 series_id（match_video_id / video_cover_map）
 *   2. 候选逐个 dramaProbe 探活，只有 playable（还有分集）才算
 * 第 2 步是必须的：映射表里会留着已经下架的剧，光看映射点进去就是 101121。
 * 请求失败一律当作「没有」，不 toast，不打断阅读。
 */

/** bookId -> 可播的 series id（null = 确认没有）；命中就不再请求，请求失败不写缓存 */
const resolved = new Map<string, string | null>();
/** 同一本书并发问一次就够（StrictMode 下 effect 会跑两遍） */
const inflight = new Map<string, Promise<string | null>>();
/** seriesId -> 探活结果，剧集列表很少变，同一个 id 反复出现也只问一次 */
const probed = new Map<string, Promise<boolean>>();

interface TimePointBody {
  data?: unknown;
  match_video_id?: unknown;
  video_cover_map?: unknown;
}

/** 兼容 { code, data } 包装和裸对象两种形态，挑出候选视频 id（按优先级） */
export function pickDramaVideoIds(raw: unknown): string[] {
  // 后端早期把 App 原文当字符串透传，先解一层，否则 typeof 不是 object 直接判空。
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!value || typeof value !== 'object') return [];
  const body = value as TimePointBody;
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as TimePointBody;

  const out: string[] = [];
  const push = (id: string) => {
    const v = id.trim();
    if (v && !out.includes(v)) out.push(v);
  };

  const matched = typeof data.match_video_id === 'string' ? data.match_video_id : '';
  if (matched.trim()) push(matched);

  const coverMap = data.video_cover_map;
  if (coverMap && typeof coverMap === 'object') {
    const entries = Object.entries(coverMap as Record<string, unknown>).filter(([k]) => k.trim() !== '');
    // 有封面的那个优先，都空就按接口给的第一顺位
    const withCover = entries.filter(([, v]) => typeof v === 'string' && v.trim() !== '');
    for (const [k] of [...withCover, ...entries]) push(k);
  }
  return out;
}

/** 兼容 { code, data } 包装和裸对象：只看 playable */
export function isPlayableProbe(raw: unknown): boolean {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  if (!value || typeof value !== 'object') return false;
  const body = value as { data?: unknown; playable?: unknown };
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as { playable?: unknown };
  return data.playable === true;
}

function probePlayable(seriesId: string): Promise<boolean> {
  const hit = probed.get(seriesId);
  if (hit) return hit;
  const job = dramaProbe(seriesId)
    .then((raw) => isPlayableProbe(raw))
    .catch(() => false)
    .then((ok) => {
      // 探活失败（网络抖动）不留缓存，下次还能再问
      if (!ok) probed.delete(seriesId);
      return ok;
    });
  probed.set(seriesId, job);
  return job;
}

function loadDramaVideoId(bookId: string): Promise<string | null> {
  const hit = resolved.get(bookId);
  if (hit !== undefined) return Promise.resolve(hit);
  const running = inflight.get(bookId);
  if (running) return running;
  const job = dramaTimePoint(bookId)
    .then(async (raw) => {
      for (const id of pickDramaVideoIds(raw)) {
        if (await probePlayable(id)) {
          resolved.set(bookId, id);
          return id;
        }
      }
      // 映射里全是下架剧：这本书在界面上就是没有改编剧
      resolved.set(bookId, null);
      return null;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(bookId);
    });
  inflight.set(bookId, job);
  return job;
}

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

  // 样式跟「听」共用 .reader-fab：同样 44px 圆、同样 11px 字，不再自己描一圈边
  return (
    <button
      className="reader-fab drama"
      title="观看短剧改编"
      aria-label="观看短剧改编"
      onClick={() => nav(`/drama/${encodeURIComponent(videoId)}`)}
    >
      <span>剧</span>
    </button>
  );
}
