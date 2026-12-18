import type { MusicItem } from "./types";

/**
 * 数据源适配层。
 *
 * 同一个前端要同时跑在两种环境：
 *  - 本地 `node server/index.mjs`：有 `/api/music/*` BFF（网易云 eapi 搜索/专辑详情、Discogs、图片代理）
 *  - 静态托管（GitHub Pages）：没有服务端，改用公开镜像 API 与直连图片
 *
 * 启动时探测 `/api/health`：可用则 serverBase = "/api/"，否则进入静态模式。
 */

let serverBase: string | null = null;
let staticMode = true;
/** 当前 BFF 是否提供 Discogs 搜索（/api/health 的 discogs 字段）；不提供时前端用个人 Token 直连 */
let serverSupportsDiscogs = false;

/**
 * 默认的网易云元数据服务（Cloudflare Pages Function，只返回歌曲/专辑/艺人信息与封面，
 * 不涉及音频地址、登录或加密接口）。静态托管时探测可用就自动使用，不可用再回退公开镜像。
 */
const DEFAULT_REMOTE_API_BASE = "https://music-table-api.pages.dev/api/";

async function probeHealth(base: string, timeoutMs = 2500): Promise<{ ok: boolean; discogs: boolean } | null> {
  try {
    const res = await fetch(`${base}health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.ok) return { ok: true, discogs: Boolean(data.discogs) };
  } catch { /* ignore */ }
  return null;
}

export async function initApiEnv(): Promise<void> {
  const env: any = (import.meta as any).env || {};
  // 可选：构建时指定一个部署在别处的 BFF 地址，例如 VITE_API_BASE=https://api.example.com/api/
  if (env.VITE_API_BASE) {
    serverBase = String(env.VITE_API_BASE).replace(/\/?$/, "/");
    staticMode = false;
    serverSupportsDiscogs = Boolean((await probeHealth(serverBase))?.discogs);
    return;
  }
  const overrideRaw = getApiOverride();
  if (overrideRaw) {
    const clean = normalizeApiOverride(overrideRaw);
    if (clean) {
      serverBase = clean;
      staticMode = false;
      serverSupportsDiscogs = Boolean((await probeHealth(clean))?.discogs);
      return;
    }
    // 清掉历史上写入的非法值（例如空输入被补成了 "/"）
    try { localStorage.removeItem(API_OVERRIDE_KEY); } catch { /* ignore */ }
  }
  const base: string = env.BASE_URL || "/";
  const localHealth = await probeHealth(`${base}api/`);
  if (localHealth?.ok) {
    serverBase = `${base}api/`;
    staticMode = false;
    serverSupportsDiscogs = localHealth.discogs;
    return;
  }
  // 没有本地 BFF：尝试默认的云端网易云元数据服务
  const remoteHealth = await probeHealth(DEFAULT_REMOTE_API_BASE, 3000);
  if (remoteHealth?.ok) {
    serverBase = DEFAULT_REMOTE_API_BASE;
    staticMode = false;
    serverSupportsDiscogs = remoteHealth.discogs;
    return;
  }
  serverBase = null;
  staticMode = true;
  serverSupportsDiscogs = false;
}

export function isStaticMode(): boolean {
  return staticMode;
}

export function setApiEnv(next: { serverBase: string | null }) {
  serverBase = next.serverBase;
  staticMode = !next.serverBase;
}

const VKEYS_BASE = "https://api.vkeys.cn/v2/music/netease";
const GD_BASE = "https://music-api.gdstudio.xyz/api.php";
const DISCOGS_BASE = "https://api.discogs.com";
const WSRV = "https://wsrv.nl/";
const DISCOGS_TOKEN_KEY = "musicTableDiscogsToken";
const API_OVERRIDE_KEY = "musicTableApiBase";

/** 校验并规范化自定义 BFF 地址：空值返回 ""；必须以 /api 结尾，且是 http(s) 绝对地址或 / 开头的路径。 */
function normalizeApiOverride(raw: string): string {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  if (!/^https?:\/\//i.test(trimmed) && !trimmed.startsWith("/")) return "";
  if (!/\/api\/?$/i.test(trimmed)) return "";
  return trimmed.replace(/\/?$/, "/");
}

/** 运行时自定义 BFF 地址（例如自己部署的 Node 服务），必须以 /api/ 结尾 */
export function getApiOverride(): string {
  try {
    return normalizeApiOverride(localStorage.getItem(API_OVERRIDE_KEY) || "");
  } catch {
    return "";
  }
}

/**
 * 保存自定义 BFF 地址。空输入表示清除（回到公共镜像）；非空但格式不对时不写入。
 * 返回 { ok, clean }：ok=false 表示输入非法。
 */
export function setApiOverride(url: string): { ok: boolean; clean: string } {
  const raw = String(url ?? "").trim();
  const clean = normalizeApiOverride(raw);
  if (raw && !clean) return { ok: false, clean: "" };
  try {
    if (clean) localStorage.setItem(API_OVERRIDE_KEY, clean);
    else localStorage.removeItem(API_OVERRIDE_KEY);
  } catch { /* ignore */ }
  serverBase = clean || null;
  staticMode = !clean;
  return { ok: true, clean };
}

export function getDiscogsToken(): string {
  try {
    return localStorage.getItem(DISCOGS_TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setDiscogsToken(token: string) {
  try {
    if (token) localStorage.setItem(DISCOGS_TOKEN_KEY, token);
    else localStorage.removeItem(DISCOGS_TOKEN_KEY);
  } catch { /* ignore */ }
}

async function fetchJson(url: string, init?: RequestInit & { timeoutMs?: number }): Promise<any> {
  const { timeoutMs, ...rest } = init || {};
  const res = await fetch(url, {
    ...rest,
    signal: rest.signal ?? AbortSignal.timeout(timeoutMs ?? 12000),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    if (!res.ok) throw new Error(`请求失败（${res.status}）`);
  }
  if (!res.ok) {
    const msg = data?.error || data?.message || data?.msg || `请求失败（${res.status}）`;
    throw new Error(String(msg));
  }
  return data;
}

function mapVkeysItem(x: any): MusicItem {
  return {
    provider: "netease",
    kind: "song",
    id: String(x.id ?? ""),
    title: x.song ?? "",
    artists: String(x.singer ?? "")
      .split("/")
      .map((s) => s.trim())
      .filter(Boolean),
    album: x.album ?? "",
    year: x.time ? String(x.time).slice(0, 4) : undefined,
    coverUrl: x.cover ? String(x.cover).replace(/^http:\/\//, "https://") : undefined,
    sourceUrl: `https://music.163.com/#/song?id=${x.id}`,
  };
}

/** VK 音乐镜像：支持分页、封面直链，只有单曲搜索。默认只取第一页（10 条）以保证响应速度。 */
async function searchVkeys(q: string, limit: number): Promise<{ items: MusicItem[]; total: number }> {
  const seen = new Set<string>();
  const collected: MusicItem[] = [];
  const first = await fetchJson(`${VKEYS_BASE}?word=${encodeURIComponent(q)}&page=1`, { timeoutMs: 9000 });
  const firstList = Array.isArray(first?.data) ? first.data : [];
  for (const raw of firstList) {
    const item = mapVkeysItem(raw);
    if (!item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    collected.push(item);
    if (collected.length >= limit) break;
  }
  // VK 每页固定 10 条；只有调用方明确想要更多时，才并行补齐第二页（超时短，失败就返回已有结果）
  if (collected.length >= 10 && limit > 10) {
    try {
      const more = await fetchJson(`${VKEYS_BASE}?word=${encodeURIComponent(q)}&page=2`, { timeoutMs: 6000 });
      const list = Array.isArray(more?.data) ? more.data : [];
      for (const raw of list) {
        const item = mapVkeysItem(raw);
        if (!item.id || seen.has(item.id)) continue;
        seen.add(item.id);
        collected.push(item);
        if (collected.length >= limit) break;
      }
    } catch { /* 第二页失败就用第一页的结果 */ }
  }
  return { items: collected.slice(0, limit), total: collected.length };
}

/** GD Studio 镜像：同样只有单曲搜索，封面是 pic 二次接口 */
async function searchGdStudio(q: string, limit: number): Promise<{ items: MusicItem[]; total: number }> {
  const data = await fetchJson(
    `${GD_BASE}?types=search&source=netease&name=${encodeURIComponent(q)}&count=${Math.min(limit, 50)}&pages=1`,
    { timeoutMs: 9000 },
  );
  if (!Array.isArray(data)) throw new Error("镜像返回格式异常");
  const items = data.map((x: any) => ({
    provider: "netease" as const,
    kind: "song",
    id: String(x.id),
    title: x.name ?? "",
    artists: Array.isArray(x.artist) ? x.artist : [],
    album: x.album ?? "",
    year: undefined,
    coverUrl: x.pic_id ? `${GD_BASE}?types=pic&source=netease&id=${encodeURIComponent(String(x.pic_id))}&size=600` : undefined,
    sourceUrl: `https://music.163.com/#/song?id=${x.id}`,
  }));
  return { items, total: items.length };
}

async function searchNeteasePublic(q: string, limit: number): Promise<{ items: MusicItem[]; total: number }> {
  // 公开镜像不稳定：VK 偶发 503/超时，GD Studio 偶发网络失败；并发竞速，先返回有结果的获胜
  const attempt = (run: () => Promise<{ items: MusicItem[]; total: number }>) =>
    run().then((res) => {
      if (res.items.length === 0) throw new Error("empty");
      return res;
    });
  try {
    return await Promise.any([attempt(() => searchVkeys(q, limit)), attempt(() => searchGdStudio(q, limit))]);
  } catch {
    throw new Error("公共镜像暂时不可用，请稍后重试；也可以在“更多 → 自定义 API 地址”填入自己部署的服务");
  }
}

async function resolveGdCoverUrl(picApiUrl: string): Promise<string | null> {
  try {
    const data = await fetchJson(picApiUrl);
    return typeof data?.url === "string" ? data.url.replace(/^http:\/\//, "https://") : null;
  } catch {
    return null;
  }
}

async function searchDiscogsDirect(q: string, limit: number): Promise<{ items: MusicItem[]; total: number }> {
  const token = getDiscogsToken();
  if (!token) {
    throw new Error("Discogs 需要 Token：在“更多 → 设置 Discogs Token”中填入后即可搜索");
  }
  const url = `${DISCOGS_BASE}/database/search?q=${encodeURIComponent(q)}&type=master&per_page=${Math.min(limit, 50)}&page=1`;
  const data = await fetchJson(url, {
    headers: { Accept: "application/json", Authorization: `Discogs token=${token}` },
  });
  const items = (data.results ?? []).map((r: any) => {
    const [artist, ...titleParts] = String(r.title ?? "").split(" - ");
    const hasArtist = titleParts.length > 0;
    return {
      provider: "discogs" as const,
      kind: r.type === "master" ? "master" : "release",
      id: String(r.id),
      title: hasArtist ? titleParts.join(" - ") : String(r.title ?? ""),
      titleRaw: r.title ?? "",
      artists: hasArtist ? [artist] : [],
      year: r.year ? String(r.year) : "",
      coverUrl: r.cover_image || r.thumb || "",
      thumbUrl: r.thumb || "",
      genres: r.genre ?? [],
      styles: r.style ?? [],
      formats: r.format ?? [],
      labels: r.label ?? [],
      sourceUrl: r.uri ?? `https://www.discogs.com/master/${r.id}`,
      masterId: r.master_id != null ? String(r.master_id) : undefined,
    };
  });
  return { items, total: data.pagination?.items ?? items.length };
}

/**
 * 静态模式下并发查询多个公开镜像，每个镜像一有结果就回调 onPartial，
 * 让界面先展示先返回的结果，不必等最慢的源。全部结束后返回合并结果。
 */
export function searchNeteasePublicProgressive(
  q: string,
  limit: number,
  onPartial: (items: MusicItem[], source: "vkeys" | "gdstudio") => void,
): Promise<{ items: MusicItem[]; total: number }> {
  const sources: Array<{ name: "vkeys" | "gdstudio"; run: () => Promise<{ items: MusicItem[]; total: number }> }> = [
    { name: "vkeys", run: () => searchVkeys(q, limit) },
    { name: "gdstudio", run: () => searchGdStudio(q, limit) },
  ];
  return new Promise((resolve, reject) => {
    let pending = sources.length;
    let anyOk = false;
    const merged = new Map<string, MusicItem>();
    let lastErr: Error | null = null;
    for (const s of sources) {
      s.run()
        .then((res) => {
          if (res.items.length > 0) {
            anyOk = true;
            for (const item of res.items) {
              if (!merged.has(item.id)) merged.set(item.id, item);
            }
            onPartial(res.items, s.name);
          }
        })
        .catch((err) => { lastErr = err as Error; })
        .finally(() => {
          pending -= 1;
          if (pending === 0) {
            if (anyOk) resolve({ items: Array.from(merged.values()), total: merged.size });
            else reject(lastErr ?? new Error("公共镜像暂时不可用，请稍后重试"));
          }
        });
    }
  });
}

export async function searchMusic(
  provider: "netease" | "discogs",
  type: string,
  q: string,
  limit = 24,
): Promise<{ items: MusicItem[]; total: number }> {
  if (serverBase) {
    if (provider === "discogs" && !serverSupportsDiscogs) {
      // 当前 BFF（例如只提供网易云元数据的云端服务）不含 Discogs，改由浏览器用个人 Token 直连
      return searchDiscogsDirect(q, limit);
    }
    const params = new URLSearchParams({ provider, type, q, limit: String(limit) });
    const res = await fetch(`${serverBase}music/search?${params.toString()}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `请求失败（${res.status}）`);
    }
    return data as { items: MusicItem[]; total: number };
  }
  if (provider === "discogs") return searchDiscogsDirect(q, limit);
  return searchNeteasePublic(q, limit);
}

export async function fetchNeteaseAlbum(id: string): Promise<{
  title?: string;
  year?: string;
  company?: string;
  tracks?: { id: string; name: string; artists: string[] }[];
}> {
  if (!serverBase) {
    throw new Error("静态托管模式暂不支持专辑详情，请在本地服务端模式使用该功能");
  }
  const res = await fetch(`${serverBase}music/album?id=${encodeURIComponent(id)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `请求失败（${res.status}）`);
  return data;
}

/** 该图片主机是否在我们的服务端代理白名单内（网易云封面、Discogs 封面） */
function isServerProxyImageUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.endsWith(".music.126.net") || host.endsWith(".discogs.com");
  } catch {
    return false;
  }
}

/** 把远程封面地址转成可写入 Canvas 的可用地址（需要 CORS 才能读像素） */
export async function resolveCoverForCanvas(url: string | undefined | null, size = 600): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  if (url.startsWith("/")) return url;
  // GD Studio 的 pic 类型返回 JSON，先解析出真实图片地址
  if (url.includes("types=pic")) {
    const real = await resolveGdCoverUrl(url);
    if (!real) return null;
    url = real;
  }
  if (serverBase && isServerProxyImageUrl(url)) {
    return `${serverBase}music/image?url=${encodeURIComponent(url)}`;
  }
  // 静态模式或不在代理白名单：wsrv.nl 图片代理，保证 CORS 且限制尺寸
  return `${WSRV}?url=${encodeURIComponent(url)}&w=${size}&h=${size}&fit=cover&output=jpg`;
}

/** 给 <img src> 用：不走 Canvas 像素读取，但同样统一代理以避开防盗链与混合内容 */
export function proxiedImage(url: string | undefined | null, size = 300): string | null {
  if (!url) return null;
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  if (url.startsWith("/")) return url;
  if (url.includes("types=pic")) return url; // JSON 端点交给 resolveCoverForCanvas 处理
  if (serverBase && isServerProxyImageUrl(url)) return `${serverBase}music/image?url=${encodeURIComponent(url)}`;
  return `${WSRV}?url=${encodeURIComponent(url)}&w=${size}&h=${size}&fit=cover&output=jpg`;
}

export function imageSourceFor(cell: { coverLocal?: string; coverUrl?: string }): string | null {
  if (cell.coverLocal) return cell.coverLocal;
  return proxiedImage(cell.coverUrl);
}
