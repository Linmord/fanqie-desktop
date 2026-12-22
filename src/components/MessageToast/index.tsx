import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  CheckCircleOutlined,
  CloseOutlined,
  CloudDownloadOutlined,
  ExclamationCircleOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons';
import {
  useMessageToast,
  type MessageToastItem,
  type MessageToastTone,
} from '@/stores/messageToast';

function defaultIcon(tone: MessageToastTone): ReactNode {
  if (tone === 'update') return <CloudDownloadOutlined />;
  if (tone === 'success') return <CheckCircleOutlined />;
  if (tone === 'warning' || tone === 'error') return <ExclamationCircleOutlined />;
  return <InfoCircleOutlined />;
}

function MessageToast({ item }: { item: MessageToastItem }) {
  const dismiss = useMessageToast((state) => state.dismiss);
  const closeRef = useRef<() => void>(() => undefined);
  closeRef.current = () => dismiss(item.id);

  useEffect(() => {
    if (item.duration <= 0) return;
    const timer = window.setTimeout(() => closeRef.current(), item.duration);
    return () => window.clearTimeout(timer);
  }, [item.token, item.duration]);

  const tone = item.tone || 'info';
  const action = item.action;
  const close = () => dismiss(item.id);
  const triggerAction = (event?: { preventDefault: () => void }) => {
    action?.onClick?.();
    if (action?.href) {
      event?.preventDefault();
      window.open(action.href, '_blank', 'noopener,noreferrer');
    }
    close();
  };
  const timerStyle = {
    '--toast-duration': `${Math.max(0, item.duration)}ms`,
  } as CSSProperties;

  return (
    <div className={`message-toast tone-${tone}`} role="status" style={timerStyle}>
      <span className="message-toast-icon" aria-hidden="true">
        {item.icon || defaultIcon(tone)}
      </span>
      <div className="message-toast-copy">
        <strong>{item.title}</strong>
        {item.description && <p>{item.description}</p>}
      </div>
      {action && (
        action.href ? (
          <a
            className="message-toast-action"
            href={action.href}
            target="_blank"
            rel="noreferrer"
            onClick={triggerAction}
          >
            {action.label}
          </a>
        ) : (
          <button type="button" className="message-toast-action" onClick={() => triggerAction()}>
            {action.label}
          </button>
        )
      )}
      <button
        type="button"
        className="message-toast-close"
        aria-label="关闭提示"
        onClick={close}
      >
        <CloseOutlined />
      </button>
      {item.duration > 0 && <span className="message-toast-timer" aria-hidden="true" />}
    </div>
  );
}

export default function MessageToastHost() {
  const items = useMessageToast((state) => state.items);
  return (
    <div className="message-toast-viewport" aria-live="polite" aria-atomic="false">
      {items.map((item) => (
        <MessageToast key={`${item.id}-${item.token}`} item={item} />
      ))}
    </div>
  );
}
