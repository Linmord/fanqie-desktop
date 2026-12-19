/** Chromium 不直接解码 HEIC；番茄新签名把部分封面返回成 .heic，统一交给网关转 JPEG。 */
export function imageSrc(url: string | null | undefined): string {
  const text = String(url || '').trim();
  if (!text) return '';
  if (text.startsWith('/heic-img?') || text.startsWith('/offline-cover/') || text.startsWith('data:') || text.startsWith('blob:')) {
    return text;
  }
  return /\.heic(?:\?|$)/i.test(text) ? `/heic-img?url=${encodeURIComponent(text)}` : text;
}
