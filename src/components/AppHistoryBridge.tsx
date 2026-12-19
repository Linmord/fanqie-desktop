import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useNavHistory } from '@/stores/navHistory';

/** 把 React Router 的 location/历史动作同步进全局页面栈，供左上角返回热区使用。 */
export default function AppHistoryBridge() {
  const location = useLocation();
  const navigationType = useNavigationType();

  useLayoutEffect(() => {
    const rawIdx = (window.history.state as { idx?: unknown } | null)?.idx;
    const idx = typeof rawIdx === 'number' ? rawIdx : Number(rawIdx);
    useNavHistory.getState().sync({
      key: location.key,
      href: `${location.pathname}${location.search}${location.hash}`,
      historyIdx: Number.isFinite(idx) ? idx : undefined,
    }, navigationType);
  }, [
    location.key,
    location.pathname,
    location.search,
    location.hash,
    navigationType,
  ]);

  return null;
}
