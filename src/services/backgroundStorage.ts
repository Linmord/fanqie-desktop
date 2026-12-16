import { getBackgroundImage, saveBackgroundImage, removeBackgroundImage } from './api';

const DB_NAME = 'fanqie-app-ui';
const STORE_NAME = 'assets';
const IMAGE_KEY = 'app-background';
const MAX_INPUT_BYTES = 12 * 1024 * 1024;
const TARGET_OUTPUT_BYTES = 3 * 1024 * 1024;
const MAX_EDGE = 2560;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif']);

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本机背景存储'));
  });
}

async function runStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = action(tx.objectStore(STORE_NAME));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('本机背景存储操作失败'));
      tx.onerror = () => reject(tx.error || new Error('本机背景存储事务失败'));
    });
  } finally {
    db.close();
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(raw: string): Uint8Array {
  const text = atob(raw);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  return bytes;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function imageMime(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (
    bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'image/webp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return 'image/avif';
  return 'application/octet-stream';
}

async function loadIdbBackgroundBlob(): Promise<Blob | null> {
  const value = await runStore<unknown>('readonly', (store) => store.get(IMAGE_KEY));
  return value instanceof Blob ? value : null;
}

export async function loadBackgroundBlob(): Promise<Blob | null> {
  const stored = await getBackgroundImage();
  if (stored?.data) {
    const bytes = base64ToBytes(stored.data);
    if (bytes.length) {
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      return new Blob([buffer], { type: imageMime(bytes) });
    }
  }
  return loadIdbBackgroundBlob();
}

async function saveIdbBackgroundBlob(blob: Blob): Promise<void> {
  await runStore<IDBValidKey>('readwrite', (store) => store.put(blob, IMAGE_KEY));
}

export async function saveBackgroundBlob(blob: Blob): Promise<void> {
  const result = await saveBackgroundImage(await blobToBase64(blob));
  if (result?.saved) return;
  await saveIdbBackgroundBlob(blob);
}

async function deleteIdbBackgroundBlob(): Promise<void> {
  await runStore<undefined>('readwrite', (store) => store.delete(IMAGE_KEY));
}

export async function deleteBackgroundBlob(): Promise<void> {
  const result = await removeBackgroundImage();
  if (!result?.removed) await deleteIdbBackgroundBlob();
}

async function decodeImage(file: Blob): Promise<{ source: HTMLImageElement; revoke: () => void }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('图片解码失败'));
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片尺寸无效');
    return { source: img, revoke: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob && blob.size > 0) resolve(blob);
      else reject(new Error('图片压缩失败：编码结果为空'));
    }, type, quality);
  });
}

async function verifyDisplayableBlob(blob: Blob): Promise<void> {
  if (!blob.size) throw new Error('图片压缩失败：编码结果为空');
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('压缩后的图片无法显示，请换一张图片'));
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('压缩后的图片尺寸无效');
  } finally {
    URL.revokeObjectURL(url);
  }
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(blob);
      const probe = document.createElement('canvas');
      probe.width = Math.min(32, bitmap.width);
      probe.height = Math.min(32, bitmap.height);
      const context = probe.getContext('2d', { willReadFrequently: true });
      if (context && probe.width > 0 && probe.height > 0) {
        context.drawImage(bitmap, 0, 0, probe.width, probe.height);
        const pixels = context.getImageData(0, 0, probe.width, probe.height).data;
        let hasVisiblePixel = false;
        for (let i = 3; i < pixels.length; i += 4) {
          if (pixels[i] > 8) {
            hasVisiblePixel = true;
            break;
          }
        }
        if (!hasVisiblePixel) throw new Error('图片内容为空，请换一张图片');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('图片内容为空')) throw error;
    } finally {
      bitmap?.close();
    }
  }
}

async function encodeCanvas(canvas: HTMLCanvasElement, webpQuality: number): Promise<Blob> {
  let lastError: unknown;
  for (const [type, quality] of [
    ['image/webp', webpQuality],
    ['image/jpeg', Math.min(0.92, webpQuality + 0.04)],
  ] as const) {
    try {
      const blob = await canvasBlob(canvas, type, quality);
      await verifyDisplayableBlob(blob);
      return blob;
    } catch (error) {
      lastError = error;
      if (error instanceof Error && error.message.includes('图片内容为空')) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('图片压缩失败');
}

export async function compressBackgroundImage(file: File): Promise<Blob> {
  if (!ACCEPTED_TYPES.has(file.type)) {
    throw new Error('仅支持 JPG、PNG、WebP 或 AVIF 图片');
  }
  if (!file.size) throw new Error('所选图片为空文件');
  if (file.size > MAX_INPUT_BYTES) throw new Error('图片不能超过 12MB');
  const decoded = await decodeImage(file);
  try {
    const width = decoded.source.naturalWidth;
    const height = decoded.source.naturalHeight;
    if (!width || !height) throw new Error('图片尺寸无效');
    let scale = Math.min(1, MAX_EDGE / Math.max(width, height));
    let quality = 0.88;
    let output: Blob | null = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      if (!context) throw new Error('当前环境无法处理背景图片');
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      output = await encodeCanvas(canvas, quality);
      if (output.size <= TARGET_OUTPUT_BYTES) break;
      quality = Math.max(0.58, quality - 0.1);
      scale *= 0.82;
    }
    if (!output) throw new Error('图片压缩失败');
    if (output.size > TARGET_OUTPUT_BYTES * 1.35) throw new Error('图片过大，压缩后仍无法保存，请换一张更小的图片');
    return output;
  } finally {
    decoded.revoke();
  }
}
