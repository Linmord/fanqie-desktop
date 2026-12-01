import type { MessageInstance } from 'antd/es/message/interface';

// antd 的静态 message.xxx 会脱离 ConfigProvider，永远用默认白底，
// 深色主题下就是一块刺眼的白条。所以启动时把 ConfigProvider 内部那个
// 实例绑到这里，store、工具函数这些非组件代码也能发提示且跟随主题。
let inst: MessageInstance | null = null;

export function bindMessage(m: MessageInstance) {
  inst = m;
}

// 网络类故障的特征词。命中就统一说人话——把 "read tcp [2409:...]:47819->[2409:...]:443
// wsarecv: A connection attempt failed..." 这种东西糊给用户没有任何意义。
const NETWORKISH = [
  'read tcp', 'dial tcp', 'wsarecv', 'wsasend', 'i/o timeout', 'no such host',
  'connection refused', 'connection reset', 'connection timed out',
  'network is unreachable', 'no route to host', 'tls handshake',
  'context deadline exceeded', 'eof',
];

// 上游把整个请求塞进错误里：Get "https://fanqienovel.com/reading/...": 后面才是原因
const URL_PREFIX = /^(get|post|put|delete|patch)\s+"[^"]*":\s*/i;

/** 把一次失败压成一句话：不暴露接口地址，不留 tcp 细节，过长就截断。 */
export function humanizeError(err: unknown, fallback = '操作失败'): string {
  let text = String((err as Error)?.message ?? err ?? '').trim();
  text = text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  if (!text) return fallback;

  const low = text.toLowerCase();
  if (NETWORKISH.some((k) => low.includes(k))) {
    // 有具体动作就用动作说话（「书架同步失败」比「网络连接失败」更知道发生了什么），
    // 没有动作才退回网络本身。
    return fallback === '操作失败' ? '网络连接失败，请检查网络' : fallback;
  }

  text = text.replace(URL_PREFIX, '').trim();
  // 上游偶尔回一整段 JSON，截一下别糊满屏
  if (text.length > 60) text = `${text.slice(0, 60)}…`;
  return text || fallback;
}

export function toastError(err: unknown, fallback?: string) {
  inst?.error(humanizeError(err, fallback));
}

export function toastOk(text: string) {
  inst?.success(text);
}

export function toastInfo(text: string) {
  inst?.info(text);
}
