import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import NarrationPanel from '@/components/NarrationPanel';
import InlineLoading from '@/components/InlineLoading';
import { readerAntdTheme, readerThemeVars } from '@/components/Reader/readerTheme';
import * as api from '@/services/api';
import { useAudio } from '@/stores/audio';
import { useReader } from '@/stores/reader';
import { useTheme } from '@/stores/theme';
import type { AudioTone, NarrationEpisode } from '@/types';
import { humanizeError } from '@/utils/toast';

const CATALOG_TIMEOUT = 8_000;

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([
    p,
    new Promise<T>((resolve) => {
      window.setTimeout(() => resolve(fallback), ms);
    }),
  ]);

/** 听书榜 / 真人讲书专用全屏页：不经过目录页，也不显示迷你播放器。 */
export default function AudioNarrationPage() {
  const { audioId = '' } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const loc = useLocation();
  const novelId = params.get('novelId') || '';
  const title = params.get('title') || '';
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'loading' | 'narrator' | 'error'>('loading');
  const startSeqRef = useRef(0);
  const readerTheme = useReader((s) => s.settings.theme);
  const dark = useTheme((s) => s.dark);
  const themeVars = useMemo(() => readerThemeVars(readerTheme, dark), [readerTheme, dark]);
  const antdTheme = useMemo(() => readerAntdTheme(themeVars), [themeVars]);

  useEffect(() => {
    if (!audioId) return;
    const seq = ++startSeqRef.current;
    let alive = true;
    let startIssued = false;
    let started = false;
    setError('');
    setPhase('loading');
    useAudio.getState().close();
    void (async () => {
      try {
        let resolvedAudioId = audioId;
        let resolvedNovelId = novelId && novelId !== audioId ? novelId : '';
        if (!resolvedNovelId) {
          const origin = await api.audioOrigin(audioId).catch(() => null);
          if (!alive || seq !== startSeqRef.current) return;
          if (origin) {
            resolvedAudioId = origin.audioBookId || audioId;
            if (origin.novelId && origin.novelId !== resolvedAudioId) {
              resolvedNovelId = origin.novelId;
            }
          }
        }
        // 先看音色能力：没有真人主播音色就是 AI 书，不能去拉不存在的主播分集/口播稿（会卡加载）。
        let tones: AudioTone[] = [];
        try {
          tones = await api.audioTones(resolvedAudioId);
        } catch {
          tones = [];
        }
        if (!alive || seq !== startSeqRef.current) return;
        const narratorTone = tones.find((t) => t.kind === 'narrator');
        const ttsTone = tones.find((t) => t.kind === 'tts');
        const narratorAbook = narratorTone?.key.startsWith('abook:')
          ? narratorTone.key.slice(6)
          : resolvedAudioId;
        // tones 拉取失败时仍走主播流程（带超时），由 start 再报错
        const hasNarrator = tones.length === 0 || !!narratorTone;

        if (!hasNarrator) {
          // 非真人讲书：不展示真人讲书界面，直接进正文，由阅读页自动起播 AI 朗读
          const textId = resolvedNovelId || resolvedAudioId;
          nav(`/reader/${encodeURIComponent(textId)}?listen=1`, { replace: true });
          return;
        }

        let catalog: NarrationEpisode[] = [];
        catalog = await withTimeout(
          api.narrationCatalog(narratorAbook).catch(() => [] as NarrationEpisode[]),
          CATALOG_TIMEOUT,
          [] as NarrationEpisode[],
        );
        if (!alive || seq !== startSeqRef.current) return;

        const bookForStart = resolvedNovelId || resolvedAudioId;
        let chapterId = bookForStart;
        // AI 书要用原小说正文的章节 id 起播 TTS；没有原小说 id 时有声版自己的 id 也能拉目录。
        const chapterSource = resolvedNovelId || (hasNarrator ? '' : resolvedAudioId);
        if (chapterSource) {
          await useReader.getState().loadChapters(chapterSource).catch(() => undefined);
          if (!alive || seq !== startSeqRef.current) return;
          chapterId = useReader.getState().chapters[0]?.id || chapterId;
        }
        if (!alive || seq !== startSeqRef.current) return;
        startIssued = true;
        setPhase('narrator');
        await useAudio.getState().start({
          bookId: bookForStart,
          bookTitle: title || (hasNarrator ? '真人主播' : 'AI 朗读'),
          chapterId,
          para: 0,
          toneKey: hasNarrator ? narratorTone?.key : ttsTone?.key,
          episodeId: hasNarrator ? catalog[0]?.id : undefined,
          tones: tones.length ? tones : undefined,
        });
        if (alive && seq === startSeqRef.current) started = true;
      } catch (e) {
        if (alive && seq === startSeqRef.current) {
          setPhase('error');
          setError(humanizeError(e, '打开听书失败'));
        }
      }
    })();
    return () => {
      alive = false;
      if (seq === startSeqRef.current) startSeqRef.current += 1;
      if (startIssued && !started) useAudio.getState().close();
    };
  }, [audioId, novelId, title, nav]);

  const close = () => {
    const background = (loc.state as { backgroundLocation?: unknown } | null)?.backgroundLocation;
    if (background) {
      nav(-1);
      return;
    }
    if (Number(window.history.state?.idx || 0) > 0) nav(-1);
    else nav('/', { replace: true });
  };

  if (phase === 'loading') {
    return (
      <div className="audio-open-loading">
        <InlineLoading text="正在打开…" />
      </div>
    );
  }

  return (
    <NarrationPanel
      open
      starting={!error}
      title={title}
      allowBackgroundInteraction
      onClose={close}
      themeVars={themeVars}
      antdTheme={antdTheme}
    />
  );
}
