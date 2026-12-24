/**
 * 封面地址的稳定 key：封面 URL 的 x-expires / x-signature 每集切换都会轮换，
 * 同一个封面每次都是一个新地址，浏览器原生缓存等于不存在，每集都要重新打
 * p3-reading-sign.fqnovelpic.com。
 *
 * 约定（必须与网关 cmd/fanqie-server/coverimg.go 的 decodeCoverKey 完全一致）：
 *   - 去掉 query 与 fragment
 *   - 再按 base64url 编码（无 padding）作为 /cover-img/<key> 的 key 段
 * 网关命中时完全不看 query，所以换签名不会换 key，图永远只回源一次。
 */

/** 去掉 query / fragment，得到「这张封面是哪张图」的稳定身份。 */
export function stableCoverKey(url: string): string {
  const text = String(url ?? '').trim();
  if (!text) return '';
  const noHash = text.split('#')[0] ?? '';
  const queryAt = noHash.indexOf('?');
  return queryAt >= 0 ? noHash.slice(0, queryAt) : noHash;
}

/** base64url 编码（无 padding）；浏览器与 node 都能跑。 */
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  // 浏览器有 btoa；node（单测里跑）没有时退回 Buffer。两者都不存在就直接放弃转码。
  const globalScope = globalThis as { btoa?: (input: string) => string; Buffer?: { from: (i: string, e: string) => { toString: (enc: string) => string } } };
  let base64 = '';
  if (typeof globalScope.btoa === 'function') base64 = globalScope.btoa(binary);
  else if (globalScope.Buffer) base64 = globalScope.Buffer.from(binary, 'binary').toString('base64');
  else return '';
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 封面是否值得走网关转发：只认番茄自家 CDN 的绝对地址，其余（data:/blob:/本地）原样放行。 */
export function isProxyableCover(url: string): boolean {
  const text = String(url ?? '').trim();
  if (!text || !/^https?:\/\//i.test(text)) return false;
  try {
    const host = new URL(text).hostname.toLowerCase();
    return ['.fqnovelpic.com', '.byteimg.com', '.bytetos.com', '.bytegoofy.com'].some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

/**
 * 把封面原始地址变成网关缓存地址 `/cover-img/<key>?src=<当前签名地址>`。
 *
 * - 不能转发的（本地图、data URL、外部站）原样返回，调用方不用判断；
 * - key 稳定 → 换集换签名也不换地址，浏览器/CSS 背景图都能吃到长缓存；
 * - `src` 只用于回源提示，命中时网关不看它，所以带不带都不影响命中率。
 */
export function coverSrc(url: string): string {
  const text = String(url ?? '').trim();
  if (!text) return '';
  if (text.startsWith('/cover-img/') || text.startsWith('data:') || text.startsWith('blob:')) return text;
  if (!isProxyableCover(text)) return text;
  const key = stableCoverKey(text);
  if (!key) return text;
  return `/cover-img/${toBase64Url(key)}?src=${encodeURIComponent(text)}`;
}

/**
 * 背景图 / mediaSession 要的是「一张稳定的图」：
 * CSS `url("…")` 里的地址必须是 key 稳定形态，不然每集都会重新拉图并闪一下。
 * 仍要带 `?src=<当前签名地址>`：网关首次未命中时只凭它回源，不带会 403；
 * key 始终是去掉 query 的稳定地址，换签名不会换缓存键。
 */
export function coverBackgroundSrc(url: string): string {
  return coverSrc(url);
}

/**
 * 把地址安全地放进 CSS `url("…")`：转义反斜杠 / 双引号 / 括号，去掉换行，
 * 避免上游畸形地址提前闭合 url() 逃逸出声明。
 */
export function cssUrlValue(url: string): string {
  const escaped = String(url ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)')
    .replace(/[\r\n\f]/g, '');
  return `url("${escaped}")`;
}
