import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { Popover } from 'antd';
import { SmileOutlined } from '@ant-design/icons';
import * as api from '@/services/api';

/**
 * 番茄 App 7.3.9.32 内置的 53 个有效评论表情 token（assets/emoji_config.json）。
 * 抖音表情表只用于补图片地址；不在白名单里的 token App 不会识别，不能放进选择器。
 */
export const FANQIE_EMOJI_TOKENS = [
  '[微笑]', '[偷笑]', '[笑]', '[什么]', '[害羞]', '[爱慕]', '[飞吻]', '[奸笑]', '[尬笑]',
  '[思考]', '[撇嘴]', '[做鬼脸]', '[酷]', '[翻白眼]', '[惊呆]', '[震惊]', '[送心]', '[委屈]',
  '[快哭了]', '[笑哭]', '[哭]', '[大笑]', '[舔屏]', '[怒]', '[捂脸]', '[吐]', '[恐惧]', '[抓狂]',
  '[敬礼]', '[石化]', '[OK]', '[赞]', '[爱心]', '[伤心]', '[KISS]', '[懂了]', '[探究]',
  '[重拳出击]', '[吃瓜]', '[盯]', '[你细品]', '[赶稿中]', '[注意]', '[饱了]', '[码住]',
  '[学会了]', '[顶帖]', '[求爆更]', '[求关注]', '[我也强推]', '[雀食神作]', '[已种草]', '[书架加一]',
] as const;

const OFFICIAL_EMOJI_SET = new Set<string>(FANQIE_EMOJI_TOKENS);

/** App 安装包里自带的 14 张官方表情，断网也能正常显示。 */
const LOCAL_DR_EMOJIS: Record<string, string> = {
  '[微笑]': '/emoji-dr/dbx.webp',
  '[笑]': '/emoji-dr/dci.webp',
  '[什么]': '/emoji-dr/dct.webp',
  '[爱慕]': '/emoji-dr/dd9.webp',
  '[飞吻]': '/emoji-dr/dd_.webp',
  '[奸笑]': '/emoji-dr/dda.webp',
  '[尬笑]': '/emoji-dr/ddb.webp',
  '[思考]': '/emoji-dr/dby.webp',
  '[撇嘴]': '/emoji-dr/dbz.webp',
  '[笑哭]': '/emoji-dr/dc9.webp',
  '[哭]': '/emoji-dr/dc_.webp',
  '[大笑]': '/emoji-dr/dca.webp',
  '[舔屏]': '/emoji-dr/dcb.webp',
  '[怒]': '/emoji-dr/dcc.webp',
};

/** 其余官方 token 用系统 emoji 兜底；真正发出的仍是番茄认识的方括号 token。 */
export const FALLBACK_EMOJIS: Record<string, string> = {
  ...LOCAL_DR_EMOJIS,
  '[偷笑]': '🤭',
  '[害羞]': '😊',
  '[做鬼脸]': '😜',
  '[酷]': '😎',
  '[翻白眼]': '🙄',
  '[惊呆]': '😳',
  '[震惊]': '😱',
  '[送心]': '❤️',
  '[委屈]': '🥺',
  '[快哭了]': '🥹',
  '[捂脸]': '🤦',
  '[吐]': '🤮',
  '[恐惧]': '😨',
  '[抓狂]': '😫',
  '[敬礼]': '🫡',
  '[石化]': '🗿',
  '[OK]': '👌',
  '[赞]': '👍',
  '[爱心]': '💗',
  '[伤心]': '💔',
  '[KISS]': '😘',
  '[懂了]': '💡',
  '[探究]': '🔍',
  '[重拳出击]': '👊',
  '[吃瓜]': '🍉',
  '[盯]': '👀',
  '[你细品]': '🍵',
  '[赶稿中]': '✍️',
  '[注意]': '⚠️',
  '[饱了]': '😋',
  '[码住]': '📌',
  '[学会了]': '📖',
  '[顶帖]': '🔝',
  '[求爆更]': '🔥',
  '[求关注]': '➕',
  '[我也强推]': '🌟',
  '[雀食神作]': '🏆',
  '[已种草]': '🌱',
  '[书架加一]': '📚',
};

const CACHE_TTL = 24 * 60 * 60 * 1000;
/** 退化成内置表情时只存 10 分钟，接口恢复后能尽早换成真表情表 */
const FALLBACK_TTL = 10 * 60 * 1000;
// v4：v3 混入了大量番茄 App 不识别的抖音 token，统一按官方白名单重建。
const KEY_PREFIX = 'fanqie.drama.emojis.v4.';
const memory = new Map<string, Record<string, string>>();

function orderedEmojiMap(remote: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const token of FANQIE_EMOJI_TOKENS) {
    out[token] = LOCAL_DR_EMOJIS[token] || remote[token] || FALLBACK_EMOJIS[token];
  }
  return out;
}

/** 读表情表：内存 -> localStorage（24h）-> 接口 -> 本地官方图/兜底 */
export async function loadEmojiMap(bookId = ''): Promise<Record<string, string>> {
  const key = KEY_PREFIX + (bookId || 'default');
  const cached = memory.get(key);
  if (cached) return cached;
  try {
    const raw = JSON.parse(localStorage.getItem(key) || 'null') as
      | { at?: number; emojis?: Record<string, string>; fallback?: boolean }
      | null;
    const ttl = raw?.fallback ? FALLBACK_TTL : CACHE_TTL;
    if (raw?.emojis && typeof raw.at === 'number' && Date.now() - raw.at < ttl
      && Object.keys(raw.emojis).length > 0) {
      memory.set(key, raw.emojis);
      return raw.emojis;
    }
  } catch {
    /* 缓存坏了就重新取，不影响显示 */
  }
  const remote: Record<string, string> = {};
  try {
    const res = await api.commentEmojis();
    const body = res && typeof res === 'object' ? res as Record<string, unknown> : undefined;
    const nested = body && typeof body.emojis === 'object' && body.emojis ? body.emojis : undefined;
    const raw = nested ?? body;
    if (raw && typeof raw === 'object') {
      for (const [token, url] of Object.entries(raw)) {
        if (OFFICIAL_EMOJI_SET.has(token) && typeof url === 'string' && url) remote[token] = url;
      }
    }
  } catch {
    /* 网络失败时保留 App 自带图和系统 emoji 兜底 */
  }
  const fallback = Object.keys(remote).length === 0;
  const emojis = orderedEmojiMap(remote);
  memory.set(key, emojis);
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), emojis, fallback }));
  } catch {
    /* 存不下不影响本次使用 */
  }
  return emojis;
}

interface Props {
  /** 选中一个 token，如 [笑哭] */
  onPick: (token: string) => void;
  /** 表情包按书取，短剧里传 seriesId 也能降级到内置表情 */
  bookId?: string;
  className?: string;
  title?: string;
  /** 播放器全屏时把弹层挂到播放器里，否则会被全屏元素盖住 */
  getPopupContainer?: () => HTMLElement;
  /** 自定义触发按钮内容；不传就是一个笑脸图标按钮 */
  children?: ReactNode;
  /** 触发按钮里图标的字号，默认 18；播放器控制条这类紧凑场景传 16 */
  size?: number;
}

export default function EmojiPicker({
  onPick, bookId = '', className = '', title = '表情', getPopupContainer, children, size = 18,
}: Props) {
  const [open, setOpen] = useState(false);
  const [emojis, setEmojis] = useState<Record<string, string>>(FALLBACK_EMOJIS);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void loadEmojiMap(bookId).then((map) => {
      if (alive && Object.keys(map).length) setEmojis(map);
    }).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, bookId]);

  const tokens = useMemo(() => Object.keys(emojis), [emojis]);

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger="click"
      placement="topRight"
      arrow={false}
      rootClassName="emoji-picker-pop"
      getPopupContainer={getPopupContainer}
      content={(
        <div className="emoji-picker">
          {tokens.map((token) => {
            const value = emojis[token];
            const isImage = /^(https?:)?\/\//i.test(value) || value.startsWith('/') || value.startsWith('data:');
            return (
              <button
                key={token}
                type="button"
                className="emoji-picker-cell"
                title={token}
                onClick={() => {
                  onPick(token);
                  setOpen(false);
                }}
              >
                {isImage
                  ? <img src={value} alt={token} referrerPolicy="no-referrer" loading="lazy" />
                  : <span>{value}</span>}
              </button>
            );
          })}
        </div>
      )}
    >
      {children ?? (
        <button
          type="button"
          className={`emoji-picker-trigger${className ? ' ' + className : ''}`}
          title={title}
          aria-label={title}
        >
          <SmileOutlined style={{ fontSize: size }} />
        </button>
      )}
    </Popover>
  );
}
