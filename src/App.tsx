import { useCallback, useEffect, useRef, useState } from "react";
import type { MusicDoc, MusicCell, MusicItem, TextAlign } from "./types";
import { computeLayout } from "./layout";
import { hitTest, renderToCanvas } from "./draw";
import { imageSourceFor, searchMusic, searchNeteasePublicProgressive, fetchNeteaseAlbum, proxiedImage, resolveCoverForCanvas, isStaticMode, getDiscogsToken, setDiscogsToken, getApiOverride, setApiOverride } from "./api";
import { loadDoc, saveDoc, defaultDoc, resizeDoc, loadImage, centerCropSquare, getCover, putCover, deleteCover } from "./storage";

const DEFAULT_ROWS = 4;
const DEFAULT_COLS = 6;

type SearchType = "song" | "album" | "artist";

export function App() {
  const [doc, setDoc] = useState<MusicDoc>(() => loadDoc());
  const [images, setImages] = useState<Map<number, HTMLImageElement>>(new Map());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.35);

  // 编辑与搜索状态
  const [editingMeta, setEditingMeta] = useState<"title" | "subtitle" | null>(null);
  const [editingCell, setEditingCell] = useState<{ index: number; field: "header" | "primary" | "secondary" } | null>(null);
  const [searchOpen, setSearchOpen] = useState<{ index: number; preset?: "discogs"; presetQuery?: string; presetResults?: MusicItem[] } | null>(null);
  const [customImageOpen, setCustomImageOpen] = useState<{ index: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [discogsDialogOpen, setDiscogsDialogOpen] = useState(false);
  const [apiDialogOpen, setApiDialogOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? null : t)), 2200);
  }, []);

  // 保存
  useEffect(() => { saveDoc(doc); }, [doc]);

  // 画布尺寸适配：按容器宽度做等比缩放，始终用真实 rect 计算点击坐标
  useEffect(() => {
    const update = () => {
      const layout = computeLayout(doc.layout.cols, doc.layout.rows);
      const container = containerRef.current;
      const avail = container ? Math.min(container.clientWidth, 1280) : 1000;
      setScale(avail / layout.width);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [doc.layout.cols, doc.layout.rows]);

  // 加载图片（coverLocal 优先从 IndexedDB 读；否则远程图片经代理）
  const coverKey = doc.cells.map((c) => c.coverLocal || c.coverUrl || "").join("|");
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const next = new Map<number, HTMLImageElement>();
      for (let i = 0; i < doc.cells.length; i++) {
        const cell = doc.cells[i];
        if (!cell.coverLocal && !cell.coverUrl) continue;
        let src: string | null = null;
        if (cell.coverLocal) {
          src = await getCover(cell.coverLocal);
        } else if (cell.coverUrl) {
          src = imageSourceFor({ coverUrl: cell.coverUrl });
        }
        if (!src) continue;
        try {
          const img = await loadImage(src);
          if (!cancelled) next.set(i, img);
        } catch { /* 单张失败忽略，格子里显示占位图 */ }
      }
      if (!cancelled) setImages(next);
    })();
    return () => { cancelled = true; };
  }, [coverKey]);

  // 重绘
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const layout = computeLayout(doc.layout.cols, doc.layout.rows);
    const dpr = window.devicePixelRatio || 1;
    const cssW = layout.width * scale;
    const cssH = layout.height * scale;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    // 直接用 renderToCanvas 产出 1x 图再按比例绘制（避免复杂变换）
    const off = renderToCanvas(doc, images, scale * dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(off, 0, 0);
  }, [doc, images, scale]);

  const updateCell = useCallback((index: number, patch: Partial<MusicCell>) => {
    setDoc((d) => {
      const cells = d.cells.map((c, i) => (i === index ? { ...c, ...patch } : c));
      return { ...d, cells };
    });
  }, []);

  const updateMeta = useCallback((patch: Partial<MusicDoc["meta"]>) => {
    setDoc((d) => ({ ...d, meta: { ...d.meta, ...patch } }));
  }, []);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const layout = computeLayout(doc.layout.cols, doc.layout.rows);
    const x = ((e.clientX - rect.left) / rect.width) * layout.width;
    const y = ((e.clientY - rect.top) / rect.height) * layout.height;
    if (y < 80 + 150) {
      setEditingMeta("title");
      return;
    }
    const hit = hitTest(doc, x, y);
    if (!hit) return;
    if (hit.zone === "cover") setSearchOpen({ index: hit.index });
    else setEditingCell({ index: hit.index, field: "header" });
  };

  const handleSelectItem = async (index: number, item: MusicItem) => {
    const ok = await applyItemToCell(index, item);
    if (ok) {
      setSearchOpen(null);
    }
  };

  const applyItemToCell = async (index: number, item: MusicItem) => {
    const cell = doc.cells[index];
    const previousLocal = cell.coverLocal;
    // 下载并裁成方形存入 IndexedDB
    let coverLocal: string | undefined;
    let coverUrl = item.coverUrl;
    if (item.coverUrl) {
      try {
        const canvasSrc = await resolveCoverForCanvas(item.coverUrl, 600);
        if (canvasSrc) {
          const cropped = await centerCropSquare(canvasSrc, 600);
          coverLocal = `cover-${index}-${Date.now()}`;
          await putCover(coverLocal, cropped);
          coverUrl = undefined;
        }
      } catch {
        // 本地裁剪失败则保留远程 URL（渲染时仍走代理）
      }
    }
    if (previousLocal && previousLocal !== coverLocal) {
      try { await deleteCover(previousLocal); } catch { /* ignore */ }
    }
    const patch: Partial<MusicCell> = {
      primary: item.title,
      secondary: (item.artists ?? []).join(" / "),
      coverLocal,
      coverUrl,
      source: { provider: item.provider, kind: item.kind, id: item.id, url: item.sourceUrl },
      extra: {
        ...(item.provider === "discogs"
          ? { discogsId: item.id, discogsUrl: item.sourceUrl, label: item.labels?.[0], year: item.year, genres: item.genres, styles: item.styles }
          : { album: item.album, albumId: item.albumId, year: item.year, company: item.company }),
      },
    };
    updateCell(index, patch);
    showToast(`已填入：${item.title}`);
    return true;
  };

  // 自定义图片：裁剪为 600×600 后存入 IndexedDB，仅替换当前格子的封面
  const applyCustomImageData = async (index: number, src: string) => {
    const cropped = await centerCropSquare(src, 600);
    const previousLocal = doc.cells[index]?.coverLocal;
    const coverId = `cover-${index}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await putCover(coverId, cropped);
    updateCell(index, { coverLocal: coverId, coverUrl: undefined });
    if (previousLocal && previousLocal !== coverId) {
      try { await deleteCover(previousLocal); } catch { /* ignore */ }
    }
  };

  const applyCustomImageFile = async (index: number, file: File) => {
    if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
    if (file.size > 20 * 1024 * 1024) throw new Error("图片太大（最大 20MB）");
    const objectUrl = URL.createObjectURL(file);
    try {
      await applyCustomImageData(index, objectUrl);
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const applyCustomImageUrl = async (index: number, rawUrl: string) => {
    const url = rawUrl.trim();
    if (!url) throw new Error("请输入图片地址");
    if (!/^(https?:\/\/|data:image\/)/i.test(url)) throw new Error("地址需以 http(s):// 或 data:image/ 开头");
    if (url.startsWith("data:")) {
      await applyCustomImageData(index, url);
      return;
    }
    try {
      await applyCustomImageData(index, url);
    } catch {
      // 部分图床不允许跨域读取，回退到支持 CORS 的图片代理再裁剪
      const proxied = `https://wsrv.nl/?url=${encodeURIComponent(url)}&w=1200&h=1200&fit=cover&output=jpg`;
      await applyCustomImageData(index, proxied);
    }
  };

  const clearCellImage = async (index: number) => {
    const previousLocal = doc.cells[index]?.coverLocal;
    if (previousLocal) {
      try { await deleteCover(previousLocal); } catch { /* ignore */ }
    }
    updateCell(index, { coverLocal: undefined, coverUrl: undefined });
  };

  const clearCell = async (index: number) => {
    const previousLocal = doc.cells[index]?.coverLocal;
    if (previousLocal) {
      try { await deleteCover(previousLocal); } catch { /* ignore */ }
    }
    updateCell(index, {
      primary: "", secondary: "", coverUrl: undefined, coverLocal: undefined,
      source: undefined, extra: undefined,
    });
  };

  const clearAllCells = async () => {
    if (!confirm("清空所有文字和图片？")) return;
    for (const cell of doc.cells) {
      if (cell.coverLocal) {
        try { await deleteCover(cell.coverLocal); } catch { /* ignore */ }
      }
    }
    setDoc((d) => ({ ...d, cells: d.cells.map((c) => ({ id: c.id, header: c.header, primary: "", secondary: "" })) }));
    setMenuOpen(false);
  };

  // 用 Discogs 匹配专辑信息：从网易云歌曲的专辑名反查，结果让用户点选确认
  const matchDiscogsAlbum = async (index: number) => {
    const cell = doc.cells[index];
    const album = cell.extra?.album || cell.primary;
    const artist = cell.secondary.split("/").map((s) => s.trim()).filter(Boolean)[0] || "";
    if (!album) { showToast("当前格子里没有专辑名"); return; }
    try {
      const res = await searchMusic("discogs", "master", `${album} ${artist}`, 8);
      if (!res.items.length) { showToast("Discogs 没有找到匹配的专辑"); return; }
      setSearchOpen({ index, preset: "discogs", presetQuery: `${album} ${artist}`, presetResults: res.items });
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const handleResize = (delta: number, axis: "rows" | "cols") => {
    setDoc((d) => {
      const rows = axis === "rows" ? Math.min(8, Math.max(1, d.layout.rows + delta)) : d.layout.rows;
      const cols = axis === "cols" ? Math.min(8, Math.max(1, d.layout.cols + delta)) : d.layout.cols;
      return resizeDoc(d, rows, cols);
    });
  };

  const exportImage = (format: "png" | "jpeg") => {
    const canvas = renderToCanvas(doc, images, 1);
    const url = format === "png" ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.92);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(doc.meta.mainTitle || "music-grid").replace(/[\\/:*?"<>|]/g, "_")}.${format === "png" ? "png" : "jpg"}`;
    a.click();
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.meta.mainTitle || "music-grid"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as MusicDoc;
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.cells) || !parsed.layout) throw new Error("格式不对");
        if (!Array.isArray(parsed.cells) || parsed.cells.length !== parsed.layout.rows * parsed.layout.cols) throw new Error("格子数量与行列不一致");
        setDoc(parsed);
        showToast("已导入 JSON");
        setMenuOpen(false);
      } catch (err) {
        showToast(`导入失败：${(err as Error).message}`);
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          音乐喜好表 <span className="brand-sub">Music Grid</span>
        </div>
        <div className="topbar-actions">
          <button className="btn" onClick={() => exportImage("png")}>导出 PNG</button>
          <button className="btn" onClick={() => exportImage("jpeg")}>导出 JPG</button>
          <div className="menu-wrap">
            <button className="btn" onClick={() => setMenuOpen((v) => !v)}>更多 ▾</button>
            {menuOpen && (
              <div className="menu">
                <button onClick={() => { setDiscogsDialogOpen(true); setMenuOpen(false); }}>设置 Discogs Token</button>
                <button onClick={() => { setApiDialogOpen(true); setMenuOpen(false); }}>自定义 API 地址</button>
                <button onClick={() => { setDoc(defaultDoc()); setMenuOpen(false); showToast("已重置为默认表格"); }}>重置为默认</button>
                <button onClick={exportJson}>导出 JSON</button>
                <label className="menu-file">
                  导入 JSON
                  <input type="file" accept="application/json" onChange={(e) => { const f = e.target.files?.[0]; if (f) importJson(f); e.currentTarget.value = ""; }} />
                </label>
                <button onClick={() => void clearAllCells()}>清空内容</button>
              </div>
            )}
          </div>
        </div>
      </header>

      <main className="main">
        <section className="canvas-panel" ref={containerRef}>
          <canvas ref={canvasRef} onClick={handleCanvasClick} className="grid-canvas" />
        </section>

        <aside className="side">
          <div className="panel">
            <h3>表格设置</h3>
            <div className="row">
              <label>行数</label>
              <div className="stepper">
                <button onClick={() => handleResize(-1, "rows")}>−</button>
                <span>{doc.layout.rows}</span>
                <button onClick={() => handleResize(1, "rows")}>+</button>
              </div>
            </div>
            <div className="row">
              <label>列数</label>
              <div className="stepper">
                <button onClick={() => handleResize(-1, "cols")}>−</button>
                <span>{doc.layout.cols}</span>
                <button onClick={() => handleResize(1, "cols")}>+</button>
              </div>
            </div>
            <div className="row">
              <label>主标题</label>
              <input value={doc.meta.mainTitle} onChange={(e) => updateMeta({ mainTitle: e.target.value })} />
            </div>
            <div className="row align-row">
              <label>对齐</label>
              <AlignPicker value={doc.meta.mainTitleAlign ?? "left"} onChange={(mainTitleAlign) => updateMeta({ mainTitleAlign })} />
            </div>
            <div className="row">
              <label>副标题</label>
              <input value={doc.meta.subtitle} onChange={(e) => updateMeta({ subtitle: e.target.value })} />
            </div>
            <div className="row align-row">
              <label>对齐</label>
              <AlignPicker value={doc.meta.subtitleAlign ?? "left"} onChange={(subtitleAlign) => updateMeta({ subtitleAlign })} />
            </div>
          <p className="hint">点击画布上的封面区域可以搜索音乐；点击表头/文字可单独编辑。也可以在下面给任意格子上传自定义图片。</p>
          </div>

          <div className="panel cell-panel">
            <h3>格子编辑</h3>
            {doc.cells.map((cell, index) => (
              <details key={cell.id} className="cell-item">
                <summary>
                  <span className="cell-idx">{index + 1}</span>
                  <span className="cell-header-text">{cell.header || "（无表头）"}</span>
                  <span className="cell-primary-text">{cell.primary || "—"}</span>
                </summary>
                <div className="cell-fields">
                  <label>表头<input value={cell.header} onChange={(e) => updateCell(index, { header: e.target.value })} /></label>
                  <label>主文字<input value={cell.primary} onChange={(e) => updateCell(index, { primary: e.target.value })} /></label>
                  <label>副文字<input value={cell.secondary} onChange={(e) => updateCell(index, { secondary: e.target.value })} /></label>
                  <div className="cell-actions">
                    <button onClick={() => setSearchOpen({ index })}>搜索封面/歌曲</button>
                    <button onClick={() => setCustomImageOpen({ index })}>自定义图片</button>
                    {(cell.primary || cell.secondary || cell.coverLocal || cell.coverUrl) && (
                      <button onClick={() => clearCell(index)}>清空</button>
                    )}
                    {cell.source?.provider === "netease" && cell.source.kind === "song" && (
                      <button onClick={() => matchDiscogsAlbum(index)}>用 Discogs 补专辑</button>
                    )}
                    {cell.extra?.albumId && (
                      <button onClick={async () => {
                        try {
                          const album = await fetchNeteaseAlbum(cell.extra!.albumId!);
                          updateCell(index, { extra: { ...cell.extra, year: album.year || cell.extra?.year, company: album.company || cell.extra?.company } });
                          showToast(`专辑《${album.title}》${album.year ? " · " + album.year : ""}${album.company ? " · " + album.company : ""}`);
                        } catch (err) { showToast((err as Error).message); }
                      }}>获取网易云专辑详情</button>
                    )}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </aside>
      </main>

      {editingMeta && (
        <TextDialog
          title={editingMeta === "title" ? "编辑主标题" : "编辑副标题"}
          value={editingMeta === "title" ? doc.meta.mainTitle : doc.meta.subtitle}
          onCancel={() => setEditingMeta(null)}
          onSave={(v) => { updateMeta(editingMeta === "title" ? { mainTitle: v } : { subtitle: v }); setEditingMeta(null); }}
        />
      )}
      {editingCell && (
        <TextDialog
          title={editingCell.field === "header" ? "编辑表头" : editingCell.field === "primary" ? "编辑主文字" : "编辑副文字"}
          value={doc.cells[editingCell.index]?.[editingCell.field] ?? ""}
          onCancel={() => setEditingCell(null)}
          onSave={(v) => { updateCell(editingCell.index, { [editingCell.field]: v } as Partial<MusicCell>); setEditingCell(null); }}
        />
      )}
      {searchOpen && (
        <SearchDialog
          index={searchOpen.index}
          preset={searchOpen.preset}
          presetQuery={searchOpen.presetQuery}
          presetResults={searchOpen.presetResults}
          onClose={() => setSearchOpen(null)}
          onSelect={handleSelectItem}
          onCustomImage={(index) => { setSearchOpen(null); setCustomImageOpen({ index }); }}
        />
      )}
      {customImageOpen && (
        <CustomImageDialog
          index={customImageOpen.index}
          hasImage={Boolean(doc.cells[customImageOpen.index]?.coverLocal || doc.cells[customImageOpen.index]?.coverUrl)}
          onApplyFile={applyCustomImageFile}
          onApplyUrl={applyCustomImageUrl}
          onClear={clearCellImage}
          onClose={() => setCustomImageOpen(null)}
          showToast={showToast}
        />
      )}
      {discogsDialogOpen && (
        <DiscogsTokenDialog onClose={() => setDiscogsDialogOpen(false)} showToast={showToast} />
      )}
      {apiDialogOpen && (
        <ApiBaseDialog
          onClose={() => setApiDialogOpen(false)}
          onSaved={() => { setApiDialogOpen(false); showToast("正在重新加载…"); window.setTimeout(() => window.location.reload(), 400); }}
          showToast={showToast}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function AlignPicker({ value, onChange }: { value: TextAlign; onChange: (v: TextAlign) => void }) {
  const options: { v: TextAlign; label: string; icon: string }[] = [
    { v: "left", label: "左对齐", icon: "≡" },
    { v: "center", label: "居中", icon: "≡" },
    { v: "right", label: "右对齐", icon: "≡" },
  ];
  return (
    <div className="align-picker" role="group" aria-label="文字对齐">
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          className={value === o.v ? "align-btn active" : "align-btn"}
          aria-pressed={value === o.v}
          title={o.label}
          onClick={() => onChange(o.v)}
        >
          <span className={`align-icon ${o.v}`}>
            <i /><i /><i />
          </span>
          <span className="align-label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

function ApiBaseDialog({ onClose, onSaved, showToast }: { onClose: () => void; onSaved: () => void; showToast: (m: string) => void }) {
  const [url, setUrl] = useState(getApiOverride());
  const save = () => {
    const raw = url.trim();
    if (!raw) {
      setApiOverride("");
      showToast("已清除自定义地址，使用公共镜像");
      onSaved();
      return;
    }
    const res = setApiOverride(raw);
    if (!res.ok) {
      showToast("地址格式不对：应为 http(s)://…/api/ 或以 / 开头的 /api/ 路径");
      return;
    }
    showToast("已保存 API 地址");
    onSaved();
  };
  const clear = () => {
    setUrl("");
    setApiOverride("");
    showToast("已清除自定义地址，使用公共镜像");
    onSaved();
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>自定义 API 地址</h3>
        <p className="hint" style={{ margin: 0 }}>
          留空则自动使用内置的网易云元数据服务（<code>https://music-table-api.pages.dev/api/</code>，提供歌曲/专辑/艺人搜索、专辑详情与封面代理）；该服务不可用时回退公开镜像（仅单曲搜索）。填入自己部署的 BFF 可覆盖，格式如 <code>https://your-server.example.com/api/</code> 或本地 <code>http://127.0.0.1:5192/api/</code>。
        </p>
        <input
          autoFocus
          placeholder="https://your-server.example.com/api/"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") onClose(); }}
        />
        <div className="modal-actions">
          <button className="btn" onClick={clear}>清除</button>
          <button className="btn primary" onClick={save}>保存并刷新</button>
        </div>
      </div>
    </div>
  );
}

function DiscogsTokenDialog({ onClose, showToast }: { onClose: () => void; showToast: (m: string) => void }) {
  const [token, setToken] = useState(getDiscogsToken());
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>Discogs Token</h3>
        <p className="hint" style={{ margin: 0 }}>
          请在 Discogs 账号设置里生成 <b>Personal Access Token</b>（Settings → Developers → Generate new token），不要填应用页的 Consumer Key/Secret。Token 仅保存在本机浏览器中，用于直连 Discogs 搜索专辑（Master）。本地服务端模式下不需要，Token 由服务端环境变量提供。
        </p>
        <input
          autoFocus
          placeholder="Discogs token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { setDiscogsToken(token.trim()); showToast(token.trim() ? "已保存 Discogs Token" : "已清除 Discogs Token"); onClose(); }
            if (e.key === "Escape") onClose();
          }}
        />
        <div className="modal-actions">
          <button className="btn" onClick={() => { setDiscogsToken(""); showToast("已清除 Discogs Token"); onClose(); }}>清除</button>
          <button className="btn primary" onClick={() => { setDiscogsToken(token.trim()); showToast(token.trim() ? "已保存 Discogs Token" : "已清除 Discogs Token"); onClose(); }}>保存</button>
        </div>
      </div>
    </div>
  );
}

function TextDialog({ title, value, onCancel, onSave }: { title: string; value: string; onCancel: () => void; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  return (
    <div className="modal-mask" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") onSave(text); if (e.key === "Escape") onCancel(); }} />
        <div className="modal-actions">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn primary" onClick={() => onSave(text)}>保存</button>
        </div>
      </div>
    </div>
  );
}

function CustomImageDialog({
  index, hasImage, onApplyFile, onApplyUrl, onClear, onClose, showToast,
}: {
  index: number;
  hasImage: boolean;
  onApplyFile: (index: number, file: File) => Promise<void>;
  onApplyUrl: (index: number, url: string) => Promise<void>;
  onClear: (index: number) => Promise<void>;
  onClose: () => void;
  showToast: (m: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = async (label: string, action: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await action();
      onClose();
      showToast(`已更新第 ${index + 1} 格图片`);
    } catch (err) {
      setError((err as Error).message || "图片处理失败");
    } finally {
      setBusy(null);
    }
  };

  const clear = async () => {
    setBusy("清除中…");
    setError(null);
    try {
      await onClear(index);
      onClose();
      showToast(`已清除第 ${index + 1} 格图片`);
    } catch (err) {
      setError((err as Error).message || "清除失败");
    } finally {
      setBusy(null);
    }
  };

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    void apply("正在处理图片…", () => onApplyFile(index, file));
  };

  return (
    <div className="modal-mask" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>自定义图片 · 第 {index + 1} 格</h3>
        <p className="hint" style={{ margin: 0 }}>
          上传本地图片或填写图片 URL；会自动居中裁成方形并保存在浏览器本地。仅替换当前格子的图片，不会改文字。支持 JPG / PNG / WebP / GIF 等。
        </p>
        <label className="btn light file-btn">
          {busy === "正在处理图片…" ? "处理中…" : "选择本地图片"}
          <input type="file" accept="image/*" disabled={Boolean(busy)} onChange={onFileChange} />
        </label>
        <div className="custom-url-row">
          <input
            placeholder="或输入图片 URL：https://example.com/cover.jpg"
            value={url}
            disabled={Boolean(busy)}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && url.trim() && !busy) void apply("正在处理图片…", () => onApplyUrl(index, url));
              if (e.key === "Escape" && !busy) onClose();
            }}
          />
          <button
            className="btn primary"
            disabled={Boolean(busy) || !url.trim()}
            onClick={() => { if (url.trim()) void apply("正在处理图片…", () => onApplyUrl(index, url)); }}
          >
            {busy === "正在处理图片…" ? "处理中…" : "应用"}
          </button>
        </div>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions custom-image-actions">
          <button className="btn" disabled={Boolean(busy) || !hasImage} onClick={() => void clear()}>
            {busy === "清除中…" ? "清除中…" : "清除图片"}
          </button>
          <button className="btn" disabled={Boolean(busy)} onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

function SearchDialog({
  index, preset, presetQuery, presetResults, onClose, onSelect, onCustomImage,
}: {
  index: number;
  preset?: "discogs";
  presetQuery?: string;
  presetResults?: MusicItem[];
  onClose: () => void;
  onSelect: (index: number, item: MusicItem) => void;
  onCustomImage: (index: number) => void;
}) {
  const [provider, setProvider] = useState<"netease" | "discogs">(preset ?? "netease");
  const [type, setType] = useState<"song" | "album" | "artist">("song");
  const staticMode = isStaticMode();
  const [q, setQ] = useState(presetQuery ?? "");
  const [results, setResults] = useState<MusicItem[]>(presetResults ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [sourceHint, setSourceHint] = useState<string>("");
  const requestId = useRef(0);
  const seenIds = useRef<Set<string>>(new Set());

  // 打开时若已有网易云歌曲信息，预填“歌名 + 歌手”
  useEffect(() => {
    if (!presetResults && !presetQuery) {
      // 不自动预填，保持输入框为空，交给用户
    }
  }, [presetResults, presetQuery]);

  const runSearch = async (nextProvider = provider, nextType = type) => {
    const query = q.trim();
    if (!query) return;
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    setSourceHint("");
    setResults([]);
    seenIds.current = new Set();
    try {
      if (nextProvider === "netease" && isStaticMode()) {
        // 静态托管：并发查询多个公开镜像，谁先返回就先展示谁的结果
        let gotAny = false;
        const res = await searchNeteasePublicProgressive(query, 10, (partial, source) => {
          if (id !== requestId.current) return;
          gotAny = true;
          setSourceHint(source === "vkeys" ? "VK 镜像" : "GD Studio 镜像");
          setResults((prev) => {
            const out = [...prev];
            for (const item of partial) {
              if (seenIds.current.has(item.id)) continue;
              seenIds.current.add(item.id);
              out.push(item);
            }
            return out;
          });
        });
        if (id !== requestId.current) return;
        if (!gotAny) setResults(res.items);
      } else {
        const res = await searchMusic(nextProvider, nextProvider === "discogs" && nextType !== "artist" ? "master" : nextProvider === "netease" ? nextType : "artist", query, 10);
        if (id !== requestId.current) return;
        setResults(res.items);
      }
    } catch (err) {
      if (id !== requestId.current) return;
      setError((err as Error).message);
      setResults([]);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  };

  const switchProvider = (p: "netease" | "discogs") => {
    setProvider(p);
    setType("song");
    setResults([]);
    setError(null);
    if (q.trim()) { /* 用户可再点搜索 */ }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal search-modal" onClick={(e) => e.stopPropagation()}>
        <div className="search-head">
          <h3>为第 {index + 1} 格选择音乐</h3>
          <div className="search-head-actions">
            <button className="btn light" onClick={() => onCustomImage(index)}>自定义图片</button>
            <button className="close-x" onClick={onClose} aria-label="关闭">✕</button>
          </div>
        </div>
        <div className="tabs">
          <button className={provider === "netease" ? "tab active" : "tab"} onClick={() => switchProvider("netease")}>网易云音乐</button>
          <button className={provider === "discogs" ? "tab active" : "tab"} onClick={() => switchProvider("discogs")}>Discogs</button>
        </div>
        {provider === "netease" && staticMode ? (
          <div className="type-row">
            <span className="chip active">单曲（静态托管 · 公开镜像）</span>
          </div>
        ) : provider === "netease" ? (
          <div className="type-row">
            {(["song", "album", "artist"] as const).map((t) => (
              <button key={t} className={type === t ? "chip active" : "chip"} onClick={() => setType(t)}>
                {t === "song" ? "歌曲" : t === "album" ? "专辑" : "艺人"}
              </button>
            ))}
          </div>
        ) : <div className="type-row"><span className="chip active">专辑（Master）</span></div>}
        <div className="search-bar">
          <input
            autoFocus
            placeholder={provider === "netease" ? "输入歌名、专辑或歌手，例如：晴天 周杰伦" : "输入专辑名，例如：叶惠美 周杰伦"}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") runSearch(); if (e.key === "Escape") onClose(); }}
          />
          <button className="btn primary" disabled={loading || !q.trim()} onClick={() => runSearch()}>{loading ? "搜索中…" : "搜索"}</button>
        </div>
        <div className="search-status">
          {error ? <span className="err">{error}</span> : results.length ? `共 ${results.length} 条候选${sourceHint ? " · 来自 " + sourceHint : ""}${loading ? " · 仍在查询其它镜像…" : ""}，点选后自动填入当前格子` : loading ? "正在搜索…" : "输入关键词后回车搜索"}
        </div>
        <div className="result-grid">
          {results.map((item) => (
            <button
              key={`${item.provider}-${item.kind}-${item.id}`}
              className="result-card"
              disabled={busyId !== null}
              onClick={async () => { setBusyId(item.id); await onSelect(index, item); setBusyId(null); }}
            >
              <div className="result-cover">
                {item.coverUrl ? <img src={proxiedImage(item.coverUrl) ?? undefined} alt={item.title} loading="lazy" /> : <span className="cover-empty">无封面</span>}
              </div>
              <div className="result-info">
                <div className="result-title">{item.title}</div>
                <div className="result-sub">{[item.artists.join(" / "), item.year, item.album].filter(Boolean).join(" · ")}</div>
                <div className="result-source">{item.provider === "netease" ? "网易云" : "Discogs"}{busyId === item.id ? " · 填入中…" : ""}</div>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
