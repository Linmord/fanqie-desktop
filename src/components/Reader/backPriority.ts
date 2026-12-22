export type ReaderBackLayer = 'comment' | 'toc' | 'settings' | 'cache' | 'search';

export const READER_BACK_PRIORITY: readonly ReaderBackLayer[] = [
  'comment',
  'toc',
  'settings',
  'cache',
  'search',
];

export function nextReaderBackLayer(open: Partial<Record<ReaderBackLayer, boolean>>): ReaderBackLayer | null {
  return READER_BACK_PRIORITY.find((layer) => !!open[layer]) ?? null;
}
