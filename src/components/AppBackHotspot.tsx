import { useLocation } from 'react-router-dom';
import { useAppBack } from '@/stores/navHistory';

/** 全局左上角返回热区：仅在全局导航栈里存在上一页时出现。 */
export default function AppBackHotspot() {
  const location = useLocation();
  const { canGoBack, goBack } = useAppBack();

  if (location.pathname.startsWith('/reader') || !canGoBack) return null;

  return (
    <>
      <button
        type="button"
        className="app-back-hotzone"
        data-app-back-hotzone
        aria-label="返回上一页"
        onClick={() => {
          goBack();
        }}
      >
        <span className="app-back-hotzone-shade" />
      </button>
      <span className="app-back-hotzone-hint" aria-hidden="true">返回</span>
    </>
  );
}
