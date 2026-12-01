import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import App from './App';
import { useTheme, antdConfig } from './stores/theme';
import { bindMessage } from './utils/toast';
import './styles/index.css';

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
  const dark = useTheme((s) => s.dark);
  const init = useTheme((s) => s.init);

  useEffect(() => {
    init();
  }, [init]);

  return (
    <ConfigProvider locale={zhCN} theme={antdConfig(dark)}>
      {/* component={false}：App 默认会套一层 .ant-app div，把 #root 的 flex 布局
          挡在外面，侧栏和正文就被挤成上下两段。这里不要那层包裹。 */}
      <AntApp component={false}>
        <MessageBridge />
        <HashRouter>
          <App />
        </HashRouter>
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
