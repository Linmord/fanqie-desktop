import type { ComicQuality } from '@/types';
import { patchAccountState, readAccountState } from './accountState';

export const COMIC_QUALITY_OPTIONS: { value: ComicQuality; label: string }[] = [
  { value: 'high', label: '原画（更清晰，占用更大）' },
  { value: 'low', label: '流畅 480p（更省流量）' },
];

const COMIC_DOWNLOAD_QUALITY_KEY = 'comicDownloadQuality';

export function normalizeComicQuality(raw: unknown): ComicQuality {
  return raw === 'low' ? 'low' : 'high';
}

export function readComicDownloadQuality(): ComicQuality {
  return normalizeComicQuality(readAccountState<unknown>(COMIC_DOWNLOAD_QUALITY_KEY, undefined));
}

export function writeComicDownloadQuality(quality: ComicQuality) {
  patchAccountState({ [COMIC_DOWNLOAD_QUALITY_KEY]: normalizeComicQuality(quality) });
}
