import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import Layout from './components/Layout';
import LoginModal from './components/LoginModal';
import MiniPlayer from './components/MiniPlayer';
import AppBackground from './components/AppBackground';
import AppFullscreenHotspot from './components/AppFullscreenHotspot';
import AppBackHotspot from './components/AppBackHotspot';
import AppHistoryBridge from './components/AppHistoryBridge';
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
      <MiniPlayer />
      <LoginModal />
    </>
  );
}
