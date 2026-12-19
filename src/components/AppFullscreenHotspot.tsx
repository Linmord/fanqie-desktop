import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import * as api from '@/services/api';

export default function AppFullscreenHotspot() {
  const location = useLocation();
  const [fullScreen, setFullScreen] = useState(false);

  useEffect(() => {
    let alive = true;
    void api.isFullScreen().then((on) => {
      if (alive) setFullScreen(on);
    }).catch(() => undefined);
    const off = api.onFullScreenChange((on) => {
      if (alive) setFullScreen(on);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  if (location.pathname.startsWith('/reader')) return null;

  return (
    <>
      <button
        type="button"
        className="app-fullscreen-hotzone"
        aria-label={fullScreen ? '退出全屏' : '进入全屏'}
        aria-pressed={fullScreen}
        onClick={() => {
          void api.toggleFullScreen().catch(() => undefined);
        }}
      >
        <span className="app-fullscreen-hotzone-shade" />
      </button>
      <span className="app-fullscreen-hotzone-hint" aria-hidden="true">
        {fullScreen ? '退出全屏' : '全屏'}
      </span>
    </>
  );
}
