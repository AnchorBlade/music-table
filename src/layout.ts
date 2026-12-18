export const CANVAS_W = 2400;
export const PAD = 80;
export const TITLE_AREA = 150;

export interface CellRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  inner: number;
  headerH: number;
  headerY: number;
  cover: { x: number; y: number; size: number };
  primaryY: number;
  primaryH: number;
  secondaryY: number;
  secondaryH: number;
}

export interface LayoutInfo {
  width: number;
  height: number;
  cellW: number;
  cellH: number;
  cols: number;
  rows: number;
  cells: CellRect[];
}

export function computeLayout(cols: number, rows: number): LayoutInfo {
  const width = CANVAS_W;
  const cellW = (width - PAD * 2) / cols;
  const inner = Math.round(cellW * 0.04);
  const headerH = 58;
  const gap = Math.round(cellW * 0.02);
  const coverSize = Math.round(cellW - inner * 2);
  const primaryH = 58;
  const secondaryH = 40;
  const cellH =
    inner + headerH + gap + coverSize + gap + primaryH + secondaryH + inner;
  const height = PAD + TITLE_AREA + rows * cellH + PAD + 40;

  const cells: CellRect[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = PAD + c * cellW;
      const y = PAD + TITLE_AREA + r * cellH;
      const coverY = y + inner + headerH + gap;
      cells.push({
        index: r * cols + c,
        x,
        y,
        w: cellW,
        h: cellH,
        inner,
        headerH,
        headerY: y + inner,
        cover: { x: x + inner, y: coverY, size: coverSize },
        primaryY: coverY + coverSize + gap,
        primaryH,
        secondaryY: coverY + coverSize + gap + primaryH,
        secondaryH,
      });
    }
  }
  return { width, height, cellW, cellH, cols, rows, cells };
}
