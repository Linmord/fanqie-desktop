import { useEffect } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Layout from './components/Layout';
import Home from './pages/Home';
import Search from './pages/Search';
import Bookshelf from './pages/Bookshelf';
import BookDetail from './pages/BookDetail';
import Reader from './pages/Reader';
import Drama from './pages/Drama';
import Settings from './pages/Settings';
import LoginModal from './components/LoginModal';
import MiniPlayer from './components/MiniPlayer';
import AppBackground from './components/AppBackground';
import * as api from './services/api';

export default function App() {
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
      <Routes>
        <Route path="/reader/:bookId/:chapterId" element={<Reader />} />
        {/* 深链：/reader/<bookId>?chapter=<itemId>&para=<startPara>，短剧「本集原著」跳过来用 */}
        <Route path="/reader/:bookId" element={<Reader />} />
        <Route element={<Layout />}>
          <Route index element={<Home />} />
          <Route path="/search" element={<Search />} />
          <Route path="/bookshelf" element={<Bookshelf />} />
          {/* 历史已并入书架页，老链接与书签重定向过去 */}
          <Route path="/history" element={<Navigate to="/bookshelf?tab=history" replace />} />
          <Route path="/book/:id" element={<BookDetail />} />
          <Route path="/settings" element={<Settings />} />
          {/* 短剧播放页：地址来自首页「短剧」tab 的卡片 */}
          <Route path="/drama/:seriesId" element={<Drama />} />
        </Route>
      </Routes>
      <MiniPlayer />
      <LoginModal />
    </>
  );
}
