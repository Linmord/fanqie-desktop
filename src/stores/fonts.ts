import { create } from 'zustand';
import type { CustomFont, ReaderFontId } from '@/types';
import * as api from '@/services/api';
import { customFontFace, customFontId } from '@/components/Reader/options';

interface FontsState {
  list: CustomFont[];
  /** 已注册到 document.fonts 的导入字体 id */
  ready: Record<string, true>;
  load: () => Promise<void>;
  /** 用 <input type=file> 选一个字体文件读进来导入；取消时返回 null */
  importFont: () => Promise<CustomFont | null>;
  remove: (id: string) => Promise<void>;
  /** 设置里选的是导入字体时，把它读进来注册好；内置字体直接返回 */
  ensure: (font: ReaderFontId) => Promise<void>;
}

const FONT_EXTS = ['.ttf', '.otf', '.woff', '.woff2'];

/** 浏览器里没有系统选择框命令：现场造一个 <input type=file>，选完读成 base64 传给网关 */
function pickFontFile(): Promise<{ name: string; data: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = FONT_EXTS.join(',');
    input.style.display = 'none';
    document.body.appendChild(input);
    let done = false;
    const finish = (value: { name: string; data: string } | null) => {
      if (done) return;
      done = true;
      input.remove();
      resolve(value);
    };
    input.addEventListener('cancel', () => finish(null));
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return finish(null);
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        finish({ name: file.name, data: comma >= 0 ? result.slice(comma + 1) : result });
      };
      reader.onerror = () => finish(null);
      reader.readAsDataURL(file);
    };
    input.click();
  });
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// 同一个字体只读一次，几个地方同时要时共用一个请求
const pending = new Map<string, Promise<void>>();

export const useFonts = create<FontsState>((set, get) => ({
  list: [],
  ready: {},

  load: async () => set({ list: await api.fontList() }),

  importFont: async () => {
    const picked = await pickFontFile();
    if (!picked) return null;
    const font = await api.fontImport(picked.name, picked.data);
    set({ list: [...get().list, font] });
    return font;
  },

  remove: async (id) => set({ list: await api.fontRemove(id) }),

  ensure: (font) => {
    const id = customFontId(font);
    if (!id || get().ready[id]) return Promise.resolve();
    let p = pending.get(id);
    if (!p) {
      p = api
        .fontData(id)
        .then(async ({ data }) => {
          const face = new FontFace(customFontFace(id), base64ToArrayBuffer(data));
          await face.load();
          document.fonts.add(face);
          set((s) => ({ ready: { ...s.ready, [id]: true } }));
        })
        .catch((err) => {
          // 文件坏了或被删了：正文继续用宋体，下次还能重试
          console.warn('字体加载失败', err);
          pending.delete(id);
        });
      pending.set(id, p);
    }
    return p;
  },
}));
