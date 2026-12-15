import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Button, ConfigProvider, Drawer, Image, Input, Segmented, Spin } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { LikeFilled, LikeOutlined, StarFilled, StarOutlined, UserOutlined } from '@ant-design/icons';
import type { ParaComment } from '@/types';
import * as api from '@/services/api';
import { parseDramaCommentPage, parseDramaReplyPage, parseSentComment } from '@/services/dramaParse';
import { useAccount } from '@/stores/account';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import { humanizeError, toastError, toastOk } from '@/utils/toast';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import EmojiPicker, { loadEmojiMap } from '@/components/EmojiPicker';

/** 短剧一次拉满 100 条，到底给「加载更多」按钮，不做无限滚动 */
const DRAMA_PAGE_SIZE = 100;
/** 剧评评分是 10 分制，界面上用 5 颗星，一颗 2 分 */
const MAX_STARS = 5;

export type CommentDrawerMode = 'para' | 'drama-series' | 'drama-ep';

interface Props {
  bookId: string;
  itemId: string;
  /** 打开的段落；null 表示关闭（段评模式） */
  para: { index: number; text: string; count: number } | null;
  onClose: () => void;
  /** 发了一条新段评，用来给正文里的气泡数 +1 */
  onPosted: (paraIndex: number) => void;
  /** 数据源：段评 / 短剧集评 / 短剧剧评，默认段评 */
  mode?: CommentDrawerMode;
  /** 短剧才有：整部剧的 series_id */
  seriesId?: string;
  /** 短剧面板的开关（段评模式由 para 决定） */
  open?: boolean;
}

/** 回复对象：root 是一级评论，target 是实际被回复的那条（可能就是 root） */
interface ReplyTarget {
  root: ParaComment;
  target: ParaComment;
}

const Ctx = createContext<{
  bookId: string;
  /** para=小说段评，drama=短剧评论 */
  kind: 'para' | 'drama';
  onReply: (root: ParaComment, target: ParaComment) => void;
  /** [偷笑] 这类表情代码对应的图片 */
  emojis: Record<string, string>;
  /** 短剧接口没有点赞入口，界面上把点赞收起来；回复走 dramaReplyAdd */
  canDigg: boolean;
  canReply: boolean;
  loadReplies: (comment: ParaComment, cursor: string) => Promise<{
    replies: ParaComment[];
    cursor: string;
    hasMore: boolean;
  }>;
}>({
  bookId: '',
  kind: 'para',
  onReply: () => {},
  emojis: {},
  canDigg: true,
  canReply: true,
  loadReplies: () => Promise.resolve({ replies: [], cursor: '', hasMore: false }),
});

function emojiIsImage(value: string) {
  return /^(https?:)?\/\//i.test(value) || value.startsWith('/') || value.startsWith('data:');
}

/** 把正文里认识的表情代码换成图片，不认识的原样保留 */
function CommentText({ text }: { text: string }) {
  const { emojis } = useContext(Ctx);
  const [expanded, setExpanded] = useState(false);
  // 只在明显偏长时才折叠，短评论保持原样（多一行「展开」反而碍眼）
  const clampable = text.length > 160 || text.split('\n').length > 8;
  return (
    <>
      <span className={`cmt-text-body${clampable && !expanded ? ' clamped' : ''}`}>
        {text.split(/(\[[^[\]]{1,8}\])/).map((part, i) => {
          const face = emojis[part];
          if (!face) return part;
          return emojiIsImage(face)
            ? <img key={i} className="cmt-emoji" src={face} referrerPolicy="no-referrer" alt={part} title={part} />
            : <span key={i} className="cmt-emoji-text" title={part}>{face}</span>;
        })}
      </span>
      {clampable && (
        <button type="button" className="cmt-expand" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : '展开'}
        </button>
      )}
    </>
  );
}

const IMAGE_BOX = 200;

/** 评论配图：按原比例缩到 200px 以内，点击看原图 */
function CommentImages({ images }: { images: ParaComment['images'] }) {
  if (!images?.length) return null;
  return (
    <div className="cmt-images">
      <Image.PreviewGroup>
        {images.map((im) => {
          const scale = im.width && im.height ? Math.min(1, IMAGE_BOX / im.width, IMAGE_BOX / im.height) : 0;
          return (
            <Image
              key={im.url}
              className="cmt-image"
              src={im.thumb}
              preview={{ src: im.url }}
              width={scale ? Math.round(im.width * scale) : undefined}
              height={scale ? Math.round(im.height * scale) : undefined}
              referrerPolicy="no-referrer"
              alt=""
            />
          );
        })}
      </Image.PreviewGroup>
    </div>
  );
}

function formatTime(ts: number) {
  if (!ts) return '';
  const diff = Date.now() / 1000 - ts;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  const d = new Date(ts * 1000);
  const md = `${d.getMonth() + 1}-${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? md : `${d.getFullYear()}-${md}`;
}

/** 未登录时弹出登录框，返回是否已登录 */
function requireLogin() {
  const { user, openLogin } = useAccount.getState();
  if (!user) openLogin();
  return !!user;
}

/** 剧评评分：10 分制折成 5 颗星 */
function ScoreLine({ score, suffix }: { score: number; suffix?: string }) {
  const stars = Math.max(0, Math.min(MAX_STARS, Math.round(score / 2)));
  return (
    <span className="cmt-score" title={`${score} 分`}>
      {Array.from({ length: MAX_STARS }, (_, i) => (
        i < stars
          ? <StarFilled key={i} className="filled" />
          : <StarOutlined key={i} className="empty" />
      ))}
      {suffix ? <em className="cmt-score-suffix">{suffix}</em> : null}
    </span>
  );
}

function LikeButton({ c }: { c: ParaComment }) {
  const { bookId, canDigg } = useContext(Ctx);
  const [liked, setLiked] = useState(c.liked);
  const [count, setCount] = useState(c.diggCount);
  const [busy, setBusy] = useState(false);

  // 先改界面再发请求，失败就改回去
  const toggle = async () => {
    if (busy || !canDigg || !requireLogin()) return;
    const next = !liked;
    const delta = next ? 1 : -1;
    setLiked(next);
    setCount((n) => Math.max(0, n + delta));
    setBusy(true);
    try {
      await api.commentDigg(bookId, c.id, next, c.isReply, c.serviceId);
    } catch (err) {
      setLiked(!next);
      setCount((n) => Math.max(0, n - delta));
      toastError(err, '点赞失败');
    } finally {
      setBusy(false);
    }
  };

  // 短剧评论接口没开放点赞，只显示个数
  if (!canDigg) {
    return count > 0
      ? <span className="cmt-digg static"><LikeOutlined /> {count}</span>
      : null;
  }

  return (
    <button className={`cmt-digg${liked ? ' liked' : ''}`} onClick={toggle} title={liked ? '取消点赞' : '点赞'}>
      {liked ? <LikeFilled /> : <LikeOutlined />} {count || ''}
    </button>
  );
}

function CommentItem({ c, root, children }: { c: ParaComment; root: ParaComment; children?: React.ReactNode }) {
  const { onReply, canReply } = useContext(Ctx);
  const [avatarFailed, setAvatarFailed] = useState(false);
  return (
    <div className="cmt-item">
      {c.avatar && !avatarFailed ? (
        <img className="cmt-avatar" src={c.avatar} referrerPolicy="no-referrer" alt="" onError={() => setAvatarFailed(true)} />
      ) : (
        <span className="cmt-avatar cmt-avatar-empty"><UserOutlined /></span>
      )}
      <div className="cmt-main">
        <div className="cmt-user">
          <span className="cmt-name">{c.userName}</span>
          {c.isAuthor && <span className="cmt-tag author">作者</span>}
          {c.isVip && <span className="vip-badge">VIP</span>}
          {c.titles.slice(0, 1).map((t) => <span key={t} className="cmt-tag">{t}</span>)}
        </div>
        {c.score ? <ScoreLine score={c.score} suffix={c.scoreSuffix} /> : null}
        <div className="cmt-text">
          {c.replyTo && <span className="cmt-reply-to">回复 {c.replyTo}：</span>}
          <CommentText text={c.text} />
        </div>
        <CommentImages images={c.images} />
        <div className="cmt-meta">
          <span>{formatTime(c.time)}</span>
          {c.authorLiked && <span className="cmt-author-liked">作者赞过</span>}
          {canReply && <button className="cmt-action" onClick={() => onReply(root, c)}>回复</button>}
          <LikeButton c={c} />
        </div>
        {children}
      </div>
    </div>
  );
}

/** 某条评论下的回复：点开才加载；mine 是刚发的回复，始终显示在最前 */
function Replies({ comment, mine }: { comment: ParaComment; mine: ParaComment[] }) {
  const { loadReplies } = useContext(Ctx);
  const [open, setOpen] = useState(false);
  const [replies, setReplies] = useState<ParaComment[]>([]);
  const [cursor, setCursor] = useState('');
  const [hasMore, setHasMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  if (!comment.replyCount && !mine.length) return null;

  const load = async () => {
    setOpen(true);
    setLoading(true);
    setError('');
    try {
      const page = await loadReplies(comment, cursor);
      setReplies((prev) => [...prev, ...page.replies]);
      setCursor(page.cursor);
      setHasMore(page.hasMore && page.replies.length > 0);
    } catch (err) {
      setError(humanizeError(err, '评论加载失败'));
    } finally {
      setLoading(false);
    }
  };

  const mineIds = new Set(mine.map((r) => r.id));
  const shown = [...mine, ...(open ? replies.filter((r) => !mineIds.has(r.id)) : [])];

  return (
    <>
      {shown.length > 0 && (
        <div className="cmt-replies">
          {shown.map((r) => <CommentItem key={r.id} c={r} root={comment} />)}
          {open && loading && <Spin size="small" />}
          {open && error && <div className="cmt-error">{error}</div>}
          {open && !loading && hasMore && <button className="cmt-link" onClick={load}>{error ? '重试' : '更多回复'}</button>}
          {open && !loading && !hasMore && replies.length > 0 && (
            <button className="cmt-link" onClick={() => setOpen(false)}>收起回复</button>
          )}
        </div>
      )}
      {!open && comment.replyCount > 0 && (
        <button className="cmt-link" onClick={load}>查看 {comment.replyCount} 条回复</button>
      )}
      {open && loading && !shown.length && <Spin size="small" />}
    </>
  );
}

const EMPTY_COMMENT: ParaComment = {
  id: '',
  isReply: false,
  userId: '',
  serviceId: 1,
  liked: false,
  text: '',
  images: [],
  time: 0,
  userName: '',
  avatar: '',
  isAuthor: false,
  isVip: false,
  titles: [],
  diggCount: 0,
  replyCount: 0,
  authorLiked: false,
  replyTo: '',
};

function Composer({
  para, itemId, bookId, replyTo, onCancelReply, onSent, kind, seriesId,
}: {
  para: NonNullable<Props['para']> | null;
  itemId: string;
  bookId: string;
  replyTo: ReplyTarget | null;
  onCancelReply: () => void;
  onSent: (c: ParaComment, replyTo: ReplyTarget | null) => void;
  /** para=段评，ep=集评，series=剧评 */
  kind: 'para' | 'ep' | 'series';
  seriesId: string;
}) {
  const { user, openLogin } = useAccount();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [score, setScore] = useState(0);
  const inputRef = useRef<TextAreaRef>(null);
  const isDrama = kind !== 'para';

  useEffect(() => {
    if (replyTo) inputRef.current?.focus();
  }, [replyTo]);

  if (!user) {
    return (
      <button className="cmt-login" onClick={openLogin}>
        {isDrama ? '登录番茄账号后可发评论' : '登录番茄账号后可发段评、点赞'}
      </button>
    );
  }

  const appendToken = (token: string) => {
    setText((prev) => (prev.length >= 1000 ? prev : prev + token));
  };

  const send = async () => {
    const content = text.trim();
    if (!content || sending) return;
    setSending(true);
    try {
      if (isDrama) {
        // 短剧回复：group_id 用评论所在的组（集评=vid、剧评=series_id），
        // book_id 由服务端补成 series_id
        if (replyTo) {
          const groupId = kind === 'series' ? (seriesId || itemId) : itemId;
          const res = await api.dramaReplyAdd(
            groupId,
            replyTo.root.id,
            replyTo.target.userId,
            replyTo.target.isReply ? replyTo.target.id : '',
            content,
          );
          const parsed = parseSentComment(res);
          const base = parsed ?? EMPTY_COMMENT;
          onSent({
            ...base,
            id: base.id || `${Date.now()}`,
            text: base.text || content,
            time: base.time || Math.floor(Date.now() / 1000),
            userName: base.userName && base.userName !== '番茄用户' ? base.userName : user.name,
            avatar: base.avatar || user.avatar,
            isReply: true,
            replyTo: base.replyTo || replyTo.target.userName,
          }, replyTo);
          setText('');
          toastOk('回复已发布');
          return;
        }
        const res = await api.dramaCommentAdd(itemId, kind, seriesId, content, kind === 'series' ? score : 0);
        const parsed = parseSentComment(res);
        const base = parsed ?? EMPTY_COMMENT;
        onSent({
          ...base,
          id: base.id || `${Date.now()}`,
          text: base.text || content,
          time: base.time || Math.floor(Date.now() / 1000),
          userName: base.userName && base.userName !== '番茄用户' ? base.userName : user.name,
          avatar: base.avatar || user.avatar,
          score: kind === 'series' && score > 0 ? score : base.score,
        }, null);
        setText('');
        setScore(0);
        toastOk(kind === 'series' ? '剧评已发布' : '集评已发布');
      } else if (para) {
        const c = replyTo
          ? await api.commentReply(
            itemId, bookId, para.index, para.text, replyTo.root.id, replyTo.target.userId, content,
            replyTo.target.isReply ? replyTo.target.id : '',
          )
          : await api.commentAdd(itemId, bookId, para.index, para.text, content);
        // 服务端回包里用户信息不一定全，用本地账号补上
        onSent({
          ...c,
          text: c.text || content,
          time: c.time || Math.floor(Date.now() / 1000),
          userName: c.userName && c.userName !== '番茄用户' ? c.userName : user.name,
          avatar: c.avatar || user.avatar,
          replyTo: c.replyTo || (replyTo?.target.isReply ? replyTo.target.userName : ''),
        }, replyTo);
        setText('');
        toastOk(replyTo ? '回复已发布' : '段评已发布');
      }
    } catch (err) {
      toastError(err, '发布失败');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="cmt-composer">
      {replyTo && (
        <div className="cmt-replying">
          <span>回复 {replyTo.target.userName}</span>
          <button className="cmt-action" onClick={onCancelReply}>取消</button>
        </div>
      )}
      {kind === 'series' && (
        <div className="cmt-score-pick">
          <span>评分</span>
          {Array.from({ length: MAX_STARS }, (_, i) => {
            const value = (i + 1) * 2;
            return (
              <button
                key={value}
                type="button"
                className={value <= score ? 'on' : ''}
                title={`${value} 分`}
                aria-label={`${value} 分`}
                onClick={() => setScore(value === score ? 0 : value)}
              >
                {value <= score ? <StarFilled /> : <StarOutlined />}
              </button>
            );
          })}
          <em>{score > 0 ? `${score} 分` : '不评分'}</em>
        </div>
      )}
      <div className="cmt-input-row">
        <Input.TextArea
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
          }}
          autoSize={{ minRows: 1, maxRows: 5 }}
          maxLength={1000}
          placeholder={
            isDrama
              ? (kind === 'series' ? '说说你对这部剧的看法' : '说说你对这一集的看法')
              : replyTo ? `回复 ${replyTo.target.userName}` : '说说你对这段的看法'
          }
        />
        <EmojiPicker onPick={appendToken} bookId={isDrama ? seriesId || bookId : bookId} className="cmt-emoji-trigger" />
        <Button type="primary" loading={sending} disabled={!text.trim()} onClick={send}>发送</Button>
      </div>
      <div className="cmt-hint">⌘ + Enter 发送 · 会以你的番茄账号公开发布</div>
    </div>
  );
}

export default function CommentDrawer({
  bookId, itemId, para, onClose, onPosted, mode = 'para', seriesId = '', open,
}: Props) {
  const { ready, init } = useAccount();
  const readerTheme = useReader((s) => s.settings.theme);
  const appDark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, appDark), [readerTheme, appDark]);
  const antdReaderTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);
  const [sort, setSort] = useState(1);
  // 短剧面板里的集评 / 剧评
  const [kind, setKind] = useState<'ep' | 'series'>(mode === 'drama-series' ? 'series' : 'ep');
  const [comments, setComments] = useState<ParaComment[]>([]);
  const [cursor, setCursor] = useState('');
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState<ReplyTarget | null>(null);
  // 自己刚发的回复，按一级评论 id 归档
  const [myReplies, setMyReplies] = useState<Record<string, ParaComment[]>>({});
  // 切段落、切排序、切集评/剧评后，丢弃还在路上的旧请求
  const gen = useRef(0);

  const isDrama = mode !== 'para';
  const opened = isDrama ? !!open : !!para;
  const seriesKey = seriesId || '';

  useEffect(() => {
    setKind(mode === 'drama-series' ? 'series' : 'ep');
  }, [mode]);

  // 直接打开阅读器时账号状态可能还没恢复
  useEffect(() => {
    if (!ready) init();
  }, [ready, init]);

  // 主进程会缓存表情表，每次打开段落取一次即可（上次失败时顺便重试）
  const [emojis, setEmojis] = useState<Record<string, string>>({});
  useEffect(() => {
    if (isDrama) {
      if (!opened) return;
      let alive = true;
      void loadEmojiMap(seriesKey || bookId).then((map) => {
        if (alive) setEmojis(map);
      }).catch(() => undefined);
      return () => {
        alive = false;
      };
    }
    // 段评与短剧评论共用同一份表情表；短剧模式 para 为 null，不能因此跳过加载，
    // 否则正文里的 [笑哭] 这类 token 会原样显示成文本。
    api.commentEmojis().then(setEmojis).catch(() => undefined);
    return undefined;
  }, [para, isDrama, opened, seriesKey, bookId]);

  const targetId = isDrama ? (kind === 'series' ? seriesKey : itemId) : itemId;
  // 短剧回复的 group_id：集评挂 vid，剧评挂 series_id
  const groupId = isDrama ? targetId : itemId;

  const load = async (reset: boolean) => {
    if (!opened) return;
    if (!isDrama && !para) return;
    const my = reset ? ++gen.current : gen.current;
    setLoading(true);
    setError('');
    try {
      if (isDrama) {
        const res = await api.dramaCommentFeed(targetId, kind, DRAMA_PAGE_SIZE, reset ? '' : cursor);
        if (my !== gen.current) return;
        const page = parseDramaCommentPage(res, DRAMA_PAGE_SIZE);
        setComments((prev) => (reset ? page.comments : [...prev, ...page.comments]));
        setCursor(page.cursor);
        setHasMore(page.hasMore);
        setTotal(page.total || page.comments.length);
      } else {
        const page = await api.commentList(itemId, bookId, para!.index, reset ? '' : cursor, sort);
        if (my !== gen.current) return;
        setComments((prev) => (reset ? page.comments : [...prev, ...page.comments]));
        setCursor(page.cursor);
        setHasMore(page.hasMore && page.comments.length > 0);
        setTotal(page.total || page.comments.length);
      }
    } catch (err) {
      if (my === gen.current) setError(humanizeError(err, '评论加载失败'));
    } finally {
      if (my === gen.current) setLoading(false);
    }
  };

  useEffect(() => {
    setComments([]);
    setCursor('');
    setHasMore(false);
    setTotal(0);
    setReplyTo(null);
    setMyReplies({});
    if (opened) void load(true);
    // 只按数据源本身变化重载：发段评后 para.count 会变，不应触发重新拉列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [para?.index, para?.text, sort, itemId, isDrama, kind, seriesKey, opened]);

  const onReply = (root: ParaComment, target: ParaComment) => {
    if (requireLogin()) setReplyTo({ root, target });
  };

  const onSent = (c: ParaComment, to: ReplyTarget | null) => {
    if (to) {
      setMyReplies((prev) => ({ ...prev, [to.root.id]: [c, ...(prev[to.root.id] || [])] }));
      setReplyTo(null);
      return;
    }
    setComments((prev) => [c, ...prev]);
    setTotal((n) => n + 1);
    if (para) onPosted(para.index);
  };

  const loadReplies = useCallback(async (comment: ParaComment, replyCursor: string) => {
    if (isDrama) {
      const res = await api.dramaReplyFeed(comment.id, groupId, 20, replyCursor);
      return parseDramaReplyPage(res);
    }
    return api.commentReplies(comment.id, replyCursor);
  }, [isDrama, groupId]);

  const ctxValue = useMemo(() => ({
    bookId,
    kind: (isDrama ? 'drama' : 'para') as 'para' | 'drama',
    onReply,
    emojis,
    canDigg: !isDrama,
    // 短剧回复走 dramaReplyAdd（commit_source=13），跟段评一样能回
    canReply: true,
    loadReplies,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [bookId, isDrama, emojis, loadReplies]);

  const shownTotal = total || comments.length;
  const emptyText = isDrama
    ? (kind === 'series' ? '还没有剧评，来说第一句' : '还没有集评，来说第一句')
    : '还没有段评，来说第一句';

  const drawer = (
    <Drawer
      open={opened}
      onClose={onClose}
      width={420}
      className="comment-drawer"
      title={isDrama ? (
        <Segmented
          size="small"
          className="cmt-kind"
          value={kind}
          onChange={(v) => setKind(v as 'ep' | 'series')}
          options={[{ label: '集评', value: 'ep' }, { label: '剧评', value: 'series' }]}
        />
      ) : `段评 ${para?.count || ''}`}
      extra={isDrama ? (
        <span className="cmt-total">共 {shownTotal} 条</span>
      ) : (
        <Segmented
          size="small"
          value={sort}
          onChange={(v) => setSort(Number(v))}
          options={[{ label: '热门', value: 1 }, { label: '最新', value: 3 }]}
        />
      )}
      footer={opened && (
        <Composer
          para={para}
          itemId={targetId}
          bookId={bookId}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          onSent={onSent}
          kind={isDrama ? kind : 'para'}
          seriesId={seriesKey}
        />
      )}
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
        footer: {
          background: themeVars['--bg-primary'],
          color: themeVars['--text-primary'],
          borderTopColor: themeVars['--border'],
        },
      }}
    >
      <Ctx.Provider value={ctxValue}>
        {!isDrama && para && <blockquote className="cmt-quote">{para.text}</blockquote>}
        {comments.map((c) => (
          <CommentItem key={c.id} c={c} root={c}>
            <Replies comment={c} mine={myReplies[c.id] || []} />
          </CommentItem>
        ))}
      </Ctx.Provider>
      <div className="cmt-footer">
        {loading && <Spin />}
        {error && <div className="cmt-error">{error}</div>}
        {!loading && (hasMore || error) && (
          <button className="cmt-link" onClick={() => load(!!error && !comments.length)}>
            {error ? '重试' : '加载更多'}
          </button>
        )}
        {!loading && !error && !hasMore && comments.length > 0 && <span>没有更多了</span>}
        {!loading && !error && !comments.length && <span>{emptyText}</span>}
      </div>
    </Drawer>
  );

  return <ConfigProvider theme={antdReaderTheme}>{drawer}</ConfigProvider>;
}
