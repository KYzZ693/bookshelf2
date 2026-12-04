/**
 * `sizes` for covers in ReleaseGrid: the column width of the page container (page padding 16 / 24 / 32 px, 12 px gaps,
 * max width 1600 px) at 3 / 4 / 5 / 6 / 7 columns from the base / sm / md / lg / xl breakpoints.
 */
export const releaseGridSizes = [
  '(min-width: 1280px) min(209px, calc((100vw - 136px) / 7))',
  '(min-width: 1024px) calc((100vw - 124px) / 6)',
  '(min-width: 768px) calc((100vw - 96px) / 5)',
  '(min-width: 640px) calc((100vw - 84px) / 4)',
  'calc((100vw - 56px) / 3)',
].join(', ')
