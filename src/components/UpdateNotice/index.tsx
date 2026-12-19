import { useEffect } from 'react';
import { CloudDownloadOutlined } from '@ant-design/icons';
import { checkUpdateShared } from '@/services/updateCheck';
import { showMessageToast } from '@/stores/messageToast';

const RELEASES_URL = 'https://github.com/Linmord/fanqie-desktop/releases/latest';

export default function UpdateNotice() {
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      void checkUpdateShared()
        .then((info) => {
          if (!alive || !info?.hasUpdate) return;
          showMessageToast({
            id: 'app-update-available',
            tone: 'update',
            icon: <CloudDownloadOutlined />,
            title: `发现新版本 v${info.latest}`,
            description: `当前 v${info.current}，点击前往发布页查看更新内容`,
            action: {
              label: '查看更新',
              href: info.url || RELEASES_URL,
            },
            duration: 5000,
          });
        })
        .catch(() => undefined);
    }, 500);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, []);

  return null;
}
