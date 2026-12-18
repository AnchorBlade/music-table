import type { MusicDoc, MusicCell } from "./types";
import { computeLayout, PAD, TITLE_AREA, CANVAS_W, type LayoutInfo, type CellRect } from "./layout";

export const FONT = `"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", "Hiragino Sans GB", sans-serif`;

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function alignX(align: "left" | "center" | "right", width: number): number {
  if (align === "center") return width / 2;
  if (align === "right") return width - PAD;
  return PAD;
}

function fitText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  baseFont: number,
  weight = 400,
  minFont = 16,
): { text: string; font: number; truncated: boolean } {
  let font = baseFont;
  ctx.font = `${weight} ${font}px ${FONT}`;
  let width = ctx.measureText(text).width;
  if (width <= maxWidth || width === 0) return { text, font, truncated: false };
  const scaled = Math.max(minFont, Math.floor((baseFont * maxWidth) / width));
  if (scaled < baseFont) {
    font = scaled;
    ctx.font = `${weight} ${font}px ${FONT}`;
    width = ctx.measureText(text).width;
  }
  if (width <= maxWidth) return { text, font, truncated: false };
  let out = text;
  while (out.length > 0 && ctx.measureText(out + "…").width > maxWidth) {
    out = out.slice(0, -1);
  }
  return { text: out + "…", font, truncated: true };
}

export interface DrawOptions {
  images: Map<number, HTMLImageElement>;
}

export function drawMusicGrid(
  ctx: CanvasRenderingContext2D,
  doc: MusicDoc,
  options: DrawOptions,
) {
  const layout: LayoutInfo = computeLayout(doc.layout.cols, doc.layout.rows);
  drawInto(ctx, doc, layout, options);
}

export function renderToCanvas(doc: MusicDoc, images: Map<number, HTMLImageElement>, scale = 1): HTMLCanvasElement {
  const layout = computeLayout(doc.layout.cols, doc.layout.rows);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(layout.width * scale);
  canvas.height = Math.round(layout.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.scale(scale, scale);
  drawInto(ctx, doc, layout, { images });
  return canvas;
}

function drawInto(
  ctx: CanvasRenderingContext2D,
  doc: MusicDoc,
  layout: LayoutInfo,
  options: DrawOptions,
) {
  const { width, height } = layout;
  ctx.save();
  ctx.fillStyle = "#f8f5f0";
  ctx.fillRect(0, 0, width, height);

  // 顶部装饰细线
  ctx.strokeStyle = "#1f1b16";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(PAD, PAD * 0.55);
  ctx.lineTo(width - PAD, PAD * 0.55);
  ctx.stroke();

  // 主标题
  const mainTitle = doc.meta.mainTitle || "未命名";
  ctx.fillStyle = "#1f1b16";
  ctx.textBaseline = "alphabetic";
  const titleBase = PAD + TITLE_AREA - 62;
  const mainAlign = doc.meta.mainTitleAlign ?? "left";
  const tf = fitText(ctx, mainTitle, width - PAD * 2, 76, 800, 28);
  ctx.font = `800 ${tf.font}px ${FONT}`;
  ctx.textAlign = mainAlign;
  ctx.fillText(tf.text, alignX(mainAlign, width), titleBase);

  // 副标题
  const sub = doc.meta.subtitle || "";
  ctx.fillStyle = "#7a6f61";
  const subAlign = doc.meta.subtitleAlign ?? "left";
  const sf = fitText(ctx, sub, width - PAD * 2, 26, 400, 18);
  ctx.font = `400 ${sf.font}px ${FONT}`;
  ctx.textAlign = subAlign;
  ctx.fillText(sf.text, alignX(subAlign, width), titleBase + 42);

  // 右上角小标记，平衡版面（固定放在分隔线下方，避免与右对齐标题重叠）
  ctx.textAlign = "right";
  ctx.fillStyle = "#b7aa97";
  ctx.font = `500 22px ${FONT}`;
  ctx.fillText("MUSIC GRID", width - PAD, 78);
  ctx.textAlign = "left";

  doc.cells.forEach((cell, index) => {
    const r: CellRect | undefined = layout.cells[index];
    if (!r) return;
    drawCell(ctx, cell, index, r, options.images);
  });

  // 底部水印
  ctx.textAlign = "right";
  ctx.fillStyle = "#b7aa97";
  ctx.font = `400 22px ${FONT}`;
  ctx.fillText("music-table", width - PAD, height - PAD * 0.5);
  ctx.textAlign = "left";
  ctx.restore();
}

function drawCell(
  ctx: CanvasRenderingContext2D,
  cell: MusicCell,
  index: number,
  r: CellRect,
  images: Map<number, HTMLImageElement>,
) {
  // 卡片底
  const radius = Math.round(r.w * 0.035);
  roundRect(ctx, r.x + r.inner * 0.6, r.y + r.inner * 0.6, r.w - r.inner * 1.2, r.h - r.inner * 1.2, radius);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.strokeStyle = "#e4dcd0";
  ctx.lineWidth = 2;
  ctx.stroke();

  const maxTextWidth = r.w - r.inner * 2 - 16;

  // 表头（水平居中）
  ctx.fillStyle = "#8a5a1f";
  const hf = fitText(ctx, cell.header || "表头", maxTextWidth, 32, 700, 18);
  ctx.font = `700 ${hf.font}px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(hf.text, r.x + r.w / 2, r.headerY + r.headerH / 2);
  ctx.textAlign = "left";

  // 封面区
  const c = r.cover;
  ctx.save();
  roundRect(ctx, c.x, c.y, c.size, c.size, Math.round(c.size * 0.03));
  ctx.clip();
  const img = images.get(index);
  if (img) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    const s = Math.min(iw, ih);
    const sx = (iw - s) / 2;
    const sy = (ih - s) / 2;
    ctx.drawImage(img, sx, sy, s, s, c.x, c.y, c.size, c.size);
  } else {
    ctx.fillStyle = "#efe9df";
    ctx.fillRect(c.x, c.y, c.size, c.size);
    // 唱片占位图形
    ctx.strokeStyle = "#cfc4b2";
    ctx.lineWidth = Math.max(3, c.size * 0.02);
    const cx = c.x + c.size / 2;
    const cy = c.y + c.size / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, c.size * 0.26, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, c.size * 0.1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, c.size * 0.03, 0, Math.PI * 2);
    ctx.fillStyle = "#cfc4b2";
    ctx.fill();
  }
  ctx.restore();
  // 封面描边
  roundRect(ctx, c.x, c.y, c.size, c.size, Math.round(c.size * 0.03));
  ctx.strokeStyle = "#e4dcd0";
  ctx.lineWidth = 2;
  ctx.stroke();

  // 主文字
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.fillStyle = "#1f1b16";
  const pf = fitText(ctx, cell.primary || "—", maxTextWidth, 34, 600, 18);
  ctx.font = `600 ${pf.font}px ${FONT}`;
  ctx.fillText(pf.text, r.x + r.inner + 8, r.primaryY + r.primaryH / 2);

  // 副文字
  ctx.fillStyle = "#7a6f61";
  const sf = fitText(ctx, cell.secondary || "", maxTextWidth, 25, 400, 16);
  ctx.font = `400 ${sf.font}px ${FONT}`;
  ctx.fillText(sf.text, r.x + r.inner + 8, r.secondaryY + r.secondaryH / 2);

  ctx.textAlign = "left";
}

/** 命中测试：返回 {index, zone}；zone 为 header/cover/text */
export function hitTest(
  doc: MusicDoc,
  x: number,
  y: number,
): { index: number; zone: "cover" | "text" } | null {
  const layout = computeLayout(doc.layout.cols, doc.layout.rows);
  for (const r of layout.cells) {
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
      if (y < r.y + r.inner + r.headerH + 10) return { index: r.index, zone: "text" };
      if (y < r.cover.y + r.cover.size) return { index: r.index, zone: "cover" };
      return { index: r.index, zone: "text" };
    }
  }
  return null;
}

export { CANVAS_W, PAD };
