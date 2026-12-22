/** 字节 CDN 的无签名 HEIC 可以直接把模板后缀换成 .image，不必经网关解码。 */
function unsignedByteimgImage(text: string): string {
  try {
    const parsed = new URL(text);
    if (!/^p\d+-novel\.byteimg\.com$/i.test(parsed.hostname) || parsed.search) return '';
    if (!/\.heic$/i.test(parsed.pathname)) return '';
    parsed.pathname = parsed.pathname.replace(/\.heic$/i, '.image');
    return parsed.toString();
  } catch {
    return '';
  }
}

/** 带签名的旧封面路径按上游做法换成无签名 CDN 图。 */
function normalizedCover(text: string): string {
  if (!/fqnovelpic\.com/i.test(text)) return '';
  const match = text.match(/(novel-(?:pic|static|images)\/[^~?#]+)/i);
  return match ? `https://p6-novel.byteimg.com/${match[1]}~tplv-shrink:320:0.image` : '';
}

/** Chromium 不直接解码 HEIC；无签名地址先改 CDN 格式，其余交给网关纯 Go 转 JPEG。 */
export function imageSrc(url: string | null | undefined): string {
  const text = String(url || '').trim();
  if (!text) return '';
  if (text.startsWith('/heic-img?') || text.startsWith('/offline-cover/') || text.startsWith('data:') || text.startsWith('blob:')) {
    return text;
  }
  const direct = unsignedByteimgImage(text);
  if (direct) return direct;
  const cover = normalizedCover(text);
  if (cover) return cover;
  return /\.heic(?:\?|$)/i.test(text) ? `/heic-img?url=${encodeURIComponent(text)}` : text;
}
