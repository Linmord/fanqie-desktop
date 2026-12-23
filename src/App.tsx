import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import LoginModal from './components/LoginModal';
import MiniPlayer from './components/MiniPlayer';
import DramaInPagePip, { DRAMA_INPAGE_PIP_CSS } from './components/DramaInPagePip';
import AppBackground from './components/AppBackground';
import AppFullscreenHotspot from './components/AppFullscreenHotspot';
import AppBackHotspot from './components/AppBackHotspot';
import AppHistoryBridge from './components/AppHistoryBridge';
import { initPipVolumeSync } from './services/pipVolumeSync';
import * as api from './services/api';

const Home = lazy(() => import('./pages/Home'));
const Search = lazy(() => import('./pages/Search'));
const Bookshelf = lazy(() => import('./pages/Bookshelf'));
const BookDetail = lazy(() => import('./pages/BookDetail'));
const Reader = lazy(() => import('./pages/Reader'));
const Drama = lazy(() => import('./pages/Drama'));
const AudioNarrationPage = lazy(() => import('./pages/AudioNarration'));
const Settings = lazy(() => import('./pages/Settings'));
const Downloads = lazy(() => import('./pages/Downloads'));

function Page({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<div className="route-loading">正在加载页面…</div>}>
      {children}
    </Suspense>
  );
}

export default function App() {
  const location = useLocation();
  const backgroundLocation = (
    location.state as { backgroundLocation?: typeof location } | null
  )?.backgroundLocation;

  // 音量跨窗同步只装一次：单一事实源在 playerVolume store，这里负责「只有本地发起才广播 + 收端不回写」。
  // 主窗与原生独立窗口各自是独立 realm，各装一次，页内浮窗/文档画中画与主窗同一 store 不需要额外同步。
  useEffect(() => initPipVolumeSync(), []);

  // F11 是应用级快捷键：首页、书架、短剧、设置、阅读器都应能进出全屏
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'F11' || event.repeat) return;
      event.preventDefault();
      event.stopPropagation();
      void api.toggleFullScreen();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  // 原生全屏（标题栏最大化钩子/全屏按钮）下按 Esc 退出全屏；播放器全屏和各类浮层自己优先处理 Esc。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (document.querySelector(
        '.ant-drawer-open, .ant-modal-wrap, .ant-popover:not(.ant-popover-hidden), .ant-select-dropdown:not(.ant-select-dropdown-hidden), .drama-fs-drawer, .drama-player.fullscreen',
      )) return;
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
        return;
      }
      void api.isFullScreen()
        .then((on) => (on ? api.setFullScreen(false) : undefined))
        .catch(() => undefined);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // 自建画中画窗口：只渲染短剧播放器的精简模式，不要左侧导航和全局浮层。
  const pipWindow = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('pip') === '1';
  if (pipWindow) {
    return (
      <Routes>
        <Route path="/drama/:seriesId" element={<Page><Drama /></Page>} />
      </Routes>
    );
  }

  // 登录弹窗放在最外层：阅读器不在 Layout 里，点赞、发段评时也要能弹出来
  return (
    <>
      <AppBackground />
      <AppHistoryBridge />
      <AppBackHotspot />
      <AppFullscreenHotspot />
      <Routes location={backgroundLocation || location}>
        <Route path="/audio/:audioId" element={<Page><AudioNarrationPage /></Page>} />
        <Route path="/reader/:bookId/:chapterId" element={<Page><Reader /></Page>} />
        {/* 深链：/reader/<bookId>?chapter=<itemId>&para=<startPara>，短剧「本集原著」跳过来用 */}
        <Route path="/reader/:bookId" element={<Page><Reader /></Page>} />
        <Route element={<Layout />}>
          <Route index element={<Page><Home /></Page>} />
          <Route path="/search" element={<Page><Search /></Page>} />
          <Route path="/bookshelf" element={<Page><Bookshelf /></Page>} />
          {/* 历史已并入书架页，老链接与书签重定向过去 */}
          <Route path="/history" element={<Navigate to="/bookshelf?tab=history" replace />} />
          <Route path="/book/:id" element={<Page><BookDetail /></Page>} />
          <Route path="/settings" element={<Page><Settings /></Page>} />
          <Route path="/downloads" element={<Page><Downloads /></Page>} />
          {/* 短剧播放页：地址来自首页「短剧」tab 的卡片 */}
          <Route path="/drama/:seriesId" element={<Page><Drama /></Page>} />
        </Route>
      </Routes>
      {backgroundLocation && (
        <Routes>
          <Route path="/audio/:audioId" element={<Page><AudioNarrationPage /></Page>} />
        </Routes>
      )}
      <style>{DRAMA_INPAGE_PIP_CSS}</style>
      <DramaInPagePip />
      <MiniPlayer />
      <LoginModal />
    </>
  );
}
