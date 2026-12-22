export const PAGED_GAP = 64;
export const PAGED_MIN_PAGE_WIDTH = 240;
export const PAGED_MIN_SPREAD_WIDTH = 460;
export const PAGED_HORIZONTAL_MARGIN = 96;
export const PAGED_PAGE_PADDING = 64;

export interface PagedLayout {
  spread: 1 | 2;
  pageW: number;
  viewW: number;
  step: number;
}

export function computePagedLayout(
  viewportWidth: number,
  pageWidthSetting: number,
  fullScreen: boolean,
): PagedLayout {
  const width = Number.isFinite(viewportWidth) ? Math.max(0, viewportWidth) : 0;
  const setting = Number.isFinite(pageWidthSetting) && pageWidthSetting > 0
    ? pageWidthSetting
    : 720;
  const pageW0 = setting - PAGED_PAGE_PADDING;
  const avail = width - PAGED_HORIZONTAL_MARGIN;
  const spread: 1 | 2 = fullScreen || avail >= PAGED_MIN_SPREAD_WIDTH * 2 + PAGED_GAP
    ? 2
    : 1;
  const fit = Math.floor((avail - (spread - 1) * PAGED_GAP) / spread);
  const pageW = Math.max(PAGED_MIN_PAGE_WIDTH, Math.min(pageW0, fit));
  const viewW = spread * pageW + (spread - 1) * PAGED_GAP;
  return { spread, pageW, viewW, step: viewW + PAGED_GAP };
}
