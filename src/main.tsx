import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import { useTheme, antdConfig } from './stores/theme';
import './styles/index.css';

function Root() {
  const dark = useTheme((s) => s.dark);
  const init = useTheme((s) => s.init);

  useEffect(() => {
    init();
  }, [init]);

  return (
    <ConfigProvider locale={zhCN} theme={antdConfig(dark)}>
      <HashRouter>
        <App />
      </HashRouter>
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
