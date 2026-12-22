import React, { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import MessageToastHost from './components/MessageToast';
import UpdateNotice from './components/UpdateNotice';
import { useTheme } from './stores/theme';
import { useReader } from './stores/reader';
import { hydrateSidebarTabs } from './stores/tabs';
import { restoreDownloadJobs } from './stores/downloadRestore';
import { hydrateAppState as hydratePlayerPrefs } from './services/appState';
import { dropLegacyNarrationSyncState } from './stores/audio';
import { hydratePlayerVolume } from './stores/playerVolume';
import { useBackground } from './stores/background';
import { readerAntdTheme, readerThemeVars } from './components/Reader/readerTheme';
import { bindMessage } from './utils/toast';
import './styles/index.css';
import './styles/settings.css';
import './styles/badges.css';
import './styles/drama.css';
import './styles/drama-theater.css';
import './styles/drama-theater-mobile.css';
import './styles/about.css';
import './styles/downloads.css';
import './styles/message-toast.css';

// antd 静态方法（message.xxx）拿不到 ConfigProvider 的 token，深色主题下是白条。
// 用 App 组件拿到内部实例再绑出去，非组件代码也能发跟随主题的提示。
function MessageBridge() {
  const { message } = AntApp.useApp();
  useEffect(() => {
    bindMessage(message);
  }, [message]);
  return null;
}

function Root() {
  const [ready, setReady] = useState(false);
  const dark = useTheme((s) => s.dark);
  const init = useTheme((s) => s.init);
  const readerTheme = useReader((s) => s.settings.theme);
  const loadSettings = useReader((s) => s.loadSettings);

  useEffect(() => {
    let alive = true;
    init();
    // 阅读主题现在管整个应用：启动就把上次选的主题读出来，主页/目录/关于一起换色
    void (async () => {
      try {
        await hydratePlayerPrefs();
        dropLegacyNarrationSyncState();
        if (!alive) return;
        hydratePlayerVolume();
        await hydrateSidebarTabs();
        await loadSettings().catch(() => undefined);
        await useBackground.getState().init().catch(() => undefined);
        if (!alive) return;
        restoreDownloadJobs();
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [init, loadSettings]);

  const palette = useMemo(() => readerThemeVars(readerTheme, dark), [readerTheme, dark]);
  const themeConfig = useMemo(() => readerAntdTheme(palette), [palette]);

  useLayoutEffect(() => {
    ConfigProvider.config({
      holderRender: (children) => (
        <ConfigProvider locale={zhCN} theme={themeConfig}>
          {children}
        </ConfigProvider>
      ),
    });
  }, [themeConfig]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    Object.entries(palette).forEach(([key, value]) => {
      if (key === 'colorScheme') root.style.colorScheme = String(value);
      else root.style.setProperty(key, String(value));
    });
  }, [palette]);

  return (
    <ConfigProvider locale={zhCN} theme={themeConfig}>
      {/* component={false}：App 默认会套一层 .ant-app div，把 #root 的 flex 布局
          挡在外面，侧栏和正文就被挤成上下两段。这里不要那层包裹。 */}
      <AntApp component={false}>
        {ready && (
          <>
            <MessageBridge />
            <HashRouter>
              <App />
            </HashRouter>
            <MessageToastHost />
            <UpdateNotice />
          </>
        )}
      </AntApp>
    </ConfigProvider>
  );
}


// 外链一律新窗口打开；没有原生壳之后用浏览器自己的窗口
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null;
  const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
  if (!anchor) return;
  const href = anchor.getAttribute('href') || '';
  if (!/^https?:\/\//i.test(href)) return;
  event.preventDefault();
  window.open(href, '_blank', 'noopener,noreferrer');
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
