import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { dramaProbe, dramaTimePoint } from '@/services/api';

/**
 * 正文右下角「剧」按钮：这本书确实有能播的改编短剧时才出现。
 *
 * 两道关：
 *   1. dramaTimePoint(bookId) 的 NovelToVideoMap 给出与本书逐章绑定的 series_id
 *   2. 候选逐个 dramaProbe 探活：必须绑定当前原著且仍可播
 * 第 2 步是必须的：映射表里会留着已经下架的剧，光看映射点进去就是 101121。
 * match_video_id 和 video_cover_map 会混入同名剧/推荐剧，不能再直接当本书改编剧。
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
  matchVideoId?: unknown;
  NovelToVideoMap?: unknown;
  novel_to_video_map?: unknown;
}

function idText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function mappedSeriesIds(value: unknown): string[] {
  const out: string[] = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const rawList of Object.values(value as Record<string, unknown>)) {
    const list = Array.isArray(rawList) ? rawList : [rawList];
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      const id = idText(record.series_id) || idText(record.seriesId);
      if (id && !out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** 兼容 { code, data } 包装和裸对象两种形态，优先取与本书章节绑定的剧 */
export function pickDramaVideoIds(raw: unknown): string[] {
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

  for (const id of mappedSeriesIds(data.NovelToVideoMap ?? data.novel_to_video_map)) push(id);
  push(idText(data.match_video_id) || idText(data.matchVideoId));
  return out;
}

/**
 * 探活必须同时证明：可播放、绑定当前书。
 *
 * 以前这里还卡 contentType===1（只要真人剧），把大量漫剧改编挡掉了：
 * 实测《大唐：李二你别慌》App 里能进并选集，探活返回 contentType=1004。
 * App 自己并不按内容类型拒绝，只要 related_novel_book_id 对得上就行。
 */
export function isPlayableProbe(raw: unknown, bookId = ''): boolean {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  if (!value || typeof value !== 'object') return false;
  const body = value as {
    data?: unknown;
    playable?: unknown;
    contentType?: unknown;
    content_type?: unknown;
    relatedNovelBookId?: unknown;
    related_novel_book_id?: unknown;
  };
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as typeof body;
  if (data.playable !== true) return false;
  if (!bookId.trim()) return true;
  const contentType = Number(data.contentType ?? data.content_type);
  const related = idText(data.relatedNovelBookId) || idText(data.related_novel_book_id);
  const knownType = !Number.isFinite(contentType) || contentType === 0
    || contentType === 1 || contentType === 1004;
  return knownType && related === bookId.trim();
}

function probePlayable(seriesId: string, bookId: string): Promise<boolean> {
  const key = `${seriesId}:${bookId}`;
  const hit = probed.get(key);
  if (hit) return hit;
  const job = dramaProbe(seriesId)
    .then((raw) => isPlayableProbe(raw, bookId))
    .catch(() => false)
    .then((ok) => {
      // 探活失败（网络抖动）不留缓存，下次还能再问
      if (!ok) probed.delete(key);
      return ok;
    });
  probed.set(key, job);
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
        if (await probePlayable(id, bookId)) {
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

  // 样式跟「听」共用 .reader-fab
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
