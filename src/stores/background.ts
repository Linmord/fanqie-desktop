import { create } from 'zustand';
import { patchAppState, readAppState } from '@/services/appState';
import {
  DEFAULT_BACKGROUND_SETTINGS,
  normalizeBackgroundSettings,
  parseBackgroundSettings,
  serializeBackgroundSettings,
  type BackgroundSettings,
} from '@/services/backgroundLogic';
import {
  compressBackgroundImage,
  deleteBackgroundBlob,
  loadBackgroundBlob,
  saveBackgroundBlob,
} from '@/services/backgroundStorage';

const SETTINGS_KEY = 'fanqie.app.background.v1';
let objectUrl = '';
let initJob: Promise<void> | null = null;

const settingsOf = (state: BackgroundSettings): BackgroundSettings => ({
  imageName: state.imageName,
  blur: state.blur,
  opacity: state.opacity,
  fit: state.fit,
  motion: state.motion,
  speed: state.speed,
  dim: state.dim,
});

function persist(settings: BackgroundSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, serializeBackgroundSettings(settings));
  } catch {
    /* 设置内存态仍然生效，失败时由后续保存提示 */
  }
  void patchAppState({ backgroundSettings: settings });
}

function storedSettings(): BackgroundSettings {
  const fromApp = readAppState().backgroundSettings;
  if (fromApp && typeof fromApp === 'object') {
    return normalizeBackgroundSettings(fromApp as Partial<BackgroundSettings>);
  }
  return parseBackgroundSettings(localStorage.getItem(SETTINGS_KEY));
}

function revokeObjectUrl() {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = '';
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return '背景图片保存失败，请检查图片格式或本机存储空间';
}

interface BackgroundStore extends BackgroundSettings {
  imageUrl: string;
  ready: boolean;
  imageReady: boolean;
  busy: boolean;
  error: string;
  init: () => Promise<void>;
  update: (patch: Partial<BackgroundSettings>) => void;
  selectImage: (file: File) => Promise<boolean>;
  markImageReady: () => void;
  reportImageError: (message?: string) => void;
  removeImage: () => Promise<void>;
  reset: () => Promise<void>;
}

export const useBackground = create<BackgroundStore>((set, get) => ({
  ...DEFAULT_BACKGROUND_SETTINGS,
  imageUrl: '',
  ready: false,
  imageReady: false,
  busy: false,
  error: '',

  init: () => {
    if (initJob) return initJob;
    initJob = (async () => {
      const stored = storedSettings();
      set(stored);
      try {
        const blob = await loadBackgroundBlob();
        if (blob && blob.size > 0) {
          revokeObjectUrl();
          objectUrl = URL.createObjectURL(blob);
          set({ imageUrl: objectUrl, imageReady: false });
        } else if (stored.imageName) {
          set({ imageUrl: '', imageReady: false, error: '未找到原背景图片，请重新选择图片；其他设置已保留' });
        }
      } catch (error) {
        initJob = null;
        set({ error: `读取本机背景失败：${errorText(error)}` });
      } finally {
        set({ ready: true });
      }
    })();
    return initJob;
  },

  update: (patch) => {
    const next = normalizeBackgroundSettings({ ...settingsOf(get()), ...patch });
    persist(next);
    set(next);
  },

  selectImage: async (file) => {
    set({ busy: true, error: '', imageReady: false });
    try {
      const blob = await compressBackgroundImage(file);
      if (!blob.size) throw new Error('图片压缩失败，请换一张图片');
      await saveBackgroundBlob(blob);
      revokeObjectUrl();
      objectUrl = URL.createObjectURL(blob);
      const next = normalizeBackgroundSettings({ ...settingsOf(get()), imageName: file.name });
      persist(next);
      set({ ...next, imageUrl: objectUrl, imageReady: false, busy: false, error: '' });
      return true;
    } catch (error) {
      set({ busy: false, imageReady: false, error: errorText(error) });
      return false;
    }
  },

  markImageReady: () => set({ imageReady: true }),

  reportImageError: (message) => {
    revokeObjectUrl();
    set({
      imageUrl: '',
      imageReady: false,
      busy: false,
      error: message || '背景图片无法显示，请重新选择图片',
    });
  },

  removeImage: async () => {
    try {
      await deleteBackgroundBlob();
      revokeObjectUrl();
      const next = normalizeBackgroundSettings({ ...settingsOf(get()), imageName: '' });
      persist(next);
      set({ ...next, imageUrl: '', imageReady: false, error: '' });
    } catch (error) {
      set({ error: `移除本机背景失败：${errorText(error)}` });
    }
  },

  reset: async () => {
    try {
      await deleteBackgroundBlob();
      revokeObjectUrl();
      persist(DEFAULT_BACKGROUND_SETTINGS);
      set({ ...DEFAULT_BACKGROUND_SETTINGS, imageUrl: '', imageReady: false, error: '' });
    } catch (error) {
      set({ error: `重置本机背景失败：${errorText(error)}` });
    }
  },
}));
