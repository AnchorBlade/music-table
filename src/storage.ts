import type { MusicDoc, MusicCell } from "./types";

const DB_NAME = "musicTableDB";
const STORE = "covers";
const DOC_KEY = "musicTableDoc_v1";

// 默认表内容来自「同人音乐个人喜好表.json」
const DEFAULT_HEADERS = [
  "入坑作", "最喜欢", "听最多", "最想安利", "最难安利",
  "近期喜欢", "喜欢但大众不爱", "讨厌但大众喜欢", "最被低估", "最被高估",
  "最近在听", "最佳混音", "最差混音", "最喜欢的曲师/制作人", "最讨厌的曲师/制作人",
  "最冷门", "最燃", "最感动", "最老", "最爽",
  "最喜欢的专辑", "最想收藏的实体CD", "最喜欢的专辑封面", "最喜欢的社团/厂牌", "最难get的社团/厂牌",
];

export function defaultDoc(): MusicDoc {
  const rows = 5, cols = 5;
  const cells: MusicCell[] = DEFAULT_HEADERS.map((header, i) => ({
    id: String(i),
    header,
    primary: "",
    secondary: "",
  }));
  return {
    version: 1,
    meta: { mainTitle: "同人音乐个人喜好表", subtitle: "", mainTitleAlign: "center" },
    layout: { rows, cols },
    cells,
  };
}

export function resizeDoc(doc: MusicDoc, rows: number, cols: number): MusicDoc {
  const total = rows * cols;
  const cells: MusicCell[] = [];
  for (let i = 0; i < total; i++) {
    cells.push(doc.cells[i] ?? { id: String(i), header: "", primary: "", secondary: "" });
  }
  return { ...doc, layout: { rows, cols }, cells };
}

export function loadDoc(): MusicDoc {
  try {
    const raw = localStorage.getItem(DOC_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as MusicDoc;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.cells)) {
        // 旧版未改动过的默认表（4×6 音乐生涯表）自动迁移到新的默认表；已有内容的表不动
        if (
          parsed.meta?.mainTitle === "我的音乐生涯个人喜好表" &&
          parsed.meta?.subtitle === "把反复听过的声音，放进二十四个格子里" &&
          parsed.layout?.rows === 4 &&
          parsed.layout?.cols === 6 &&
          parsed.cells.every((c) => !c.primary && !c.secondary && !c.coverUrl && !c.coverLocal)
        ) {
          return defaultDoc();
        }
        return parsed;
      }
    }
  } catch { /* fall through */ }
  return defaultDoc();
}

export function saveDoc(doc: MusicDoc) {
  try {
    localStorage.setItem(DOC_KEY, JSON.stringify(doc));
  } catch (err) {
    console.error("保存文档失败（localStorage 可能已满）", err);
  }
}

export function clearDoc() {
  try { localStorage.removeItem(DOC_KEY); } catch { /* ignore */ }
}

// ---- IndexedDB for local cover crops (dataURL strings) ----

function openDB(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function putCover(id: string, dataUrl: string) {
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(dataUrl, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

export async function getCover(id: string): Promise<string | null> {
  const db = await openDB();
  if (!db) return null;
  const value = await new Promise<string | null>((resolve) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve((req.result as string) ?? null);
    req.onerror = () => resolve(null);
  });
  db.close();
  return value;
}

export async function deleteCover(id: string) {
  const db = await openDB();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

/** 把任意图片 URL / dataURL 读成 HTMLImageElement（带超时） */
export function loadImage(src: string, timeoutMs = 12000): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // 跨域图片必须声明 anonymous 才能使用 CORS 并在 canvas 上读取像素（导出/裁剪需要）
    if (/^https?:\/\//i.test(src)) img.crossOrigin = "anonymous";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("图片加载超时"));
    }, timeoutMs);
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("图片加载失败"));
    };
    img.src = src;
  });
}

/** 居中裁成 1:1 并压缩到指定边长 (dataURL) */
export async function centerCropSquare(src: string, size = 480): Promise<string> {
  const img = await loadImage(src);
  const s = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - s) / 2;
  const sy = (img.naturalHeight - s) / 2;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 canvas");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(img, sx, sy, s, s, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", 0.86);
}
