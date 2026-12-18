// Cloudflare Worker：music-table 的网易云元数据 BFF
// 仅提供「歌曲 / 专辑 / 艺人」的文字信息与封面地址，不涉及音频地址、登录、eapi/weapi 加密。
// 单文件、可直接粘贴到 Cloudflare 控制台（Workers & Pages → Create → Create Worker → 粘贴 → Deploy），
// 也可以用 `wrangler deploy`（见同目录 wrangler.toml）。
//
// 路由（全部带 Access-Control-Allow-Origin: *）：
//   GET /api/health
//   GET /api/music/search?provider=netease&type=song|album|artist&q=..&limit=..&offset=..
//   GET /api/music/album?id=18905
//   GET /api/music/image?url=https://p1.music.126.net/..   （白名单 *.music.126.net / *.discogs.com，仅图片）
//
// 接口路径与字段映射参考了 nya-owo/cloudy-netease 的 src/search.ts：
// 直接 GET https://music.163.com/api/cloudsearch/pc 与 /api/v1/album/{id}，普通 UA + Referer 即可。

const SITE = "https://music.163.com";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

// ---------- 网易云元数据 ----------

async function webGet(path, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) qs.set(k, String(v));
  }
  const url = `${SITE}${path}${qs.toString() ? `?${qs}` : ""}`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Referer: `${SITE}/`, Accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: 300 },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`网易云返回了非 JSON 响应（HTTP ${res.status}）`);
  }
  return body;
}

function toHttps(url) {
  return typeof url === "string" && url.startsWith("http://") ? `https://${url.slice(7)}` : url || "";
}

function yearOf(ms) {
  if (!ms || typeof ms !== "number") return "";
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? "" : String(d.getFullYear());
}

const TYPE_MAP = { song: 1, album: 10, artist: 100 };

function mapSong(s) {
  return {
    provider: "netease",
    kind: "song",
    id: String(s.id),
    title: s.name ?? "",
    artists: (s.ar ?? []).map((a) => a.name).filter(Boolean),
    album: s.al?.name ?? "",
    albumId: s.al?.id != null ? String(s.al.id) : undefined,
    year: yearOf(s.publishTime),
    coverUrl: toHttps(s.al?.picUrl),
    durationMs: s.dt ?? undefined,
    alias: s.alia ?? [],
    sourceUrl: `${SITE}/#/song?id=${s.id}`,
  };
}

function mapAlbum(a) {
  return {
    provider: "netease",
    kind: "album",
    id: String(a.id),
    title: a.name ?? "",
    artists: [...new Set([a.artist?.name, ...(a.artists ?? []).map((x) => x?.name)].filter(Boolean))],
    year: yearOf(a.publishTime),
    publishTime: a.publishTime ?? undefined,
    company: a.company || undefined,
    size: a.size ?? undefined,
    coverUrl: toHttps(a.picUrl),
    tags: a.tags || undefined,
    sourceUrl: `${SITE}/#/album?id=${a.id}`,
  };
}

function mapArtist(a) {
  return {
    provider: "netease",
    kind: "artist",
    id: String(a.id),
    title: a.name ?? "",
    artists: [a.name].filter(Boolean),
    alias: a.alias ?? [],
    coverUrl: toHttps(a.picUrl),
    albumSize: a.albumSize ?? undefined,
    sourceUrl: `${SITE}/#/artist?id=${a.id}`,
  };
}

async function searchNetease({ q, type = "song", limit = 20, offset = 0 }) {
  const query = String(q ?? "").trim();
  if (!query) throw new Error("搜索词不能为空");
  const kind = type in TYPE_MAP ? type : "song";
  const max = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const start = Math.max(Number(offset) || 0, 0);
  const body = await webGet("/api/cloudsearch/pc", {
    s: query,
    type: TYPE_MAP[kind],
    limit: max,
    offset: start,
    total: true,
  });
  if (body.code !== 200 || !body.result) {
    throw new Error(body.message || body.msg || `网易云搜索失败（code ${body.code}）`);
  }
  const r = body.result;
  const items =
    kind === "song"
      ? (r.songs ?? []).map(mapSong)
      : kind === "album"
        ? (r.albums ?? []).map(mapAlbum)
        : (r.artists ?? []).map(mapArtist);
  const total = kind === "song" ? r.songCount : kind === "album" ? r.albumCount : r.artistCount;
  return { provider: "netease", kind, items, total: total ?? items.length, offset: start };
}

async function getNeteaseAlbum(id) {
  const albumId = String(id ?? "").trim();
  if (!/^\d+$/.test(albumId)) throw new Error("无效的专辑 id");
  const body = await webGet(`/api/v1/album/${albumId}`);
  if (body.code !== 200 || !body.album) {
    throw new Error(body.message || body.msg || `获取专辑详情失败（code ${body.code}）`);
  }
  const a = body.album;
  return {
    provider: "netease",
    kind: "album",
    id: albumId,
    title: a.name ?? "",
    artists: (a.artists ?? [a.artist]).map((x) => x?.name ?? x).filter(Boolean),
    year: yearOf(a.publishTime),
    publishTime: a.publishTime ?? undefined,
    company: a.company || undefined,
    size: a.size ?? undefined,
    coverUrl: toHttps(a.picUrl),
    tags: a.tags || undefined,
    description: a.description || undefined,
    alias: a.alias ?? [],
    tracks: (body.songs ?? []).map((s) => ({
      no: s.no,
      id: String(s.id),
      name: s.name,
      artists: (s.ar ?? []).map((x) => x.name),
    })),
    sourceUrl: `${SITE}/#/album?id=${albumId}`,
  };
}

// ---------- 图片代理（仅封面） ----------

const IMAGE_HOST_SUFFIXES = [".music.126.net", ".discogs.com"];
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function isAllowedImageUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return IMAGE_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
  } catch {
    return false;
  }
}

// ---------- HTTP 处理 ----------

const cache = new Map();
const CACHE_MS = 60000;

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...CORS },
  });
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (request.method !== "GET") return json(405, { error: "仅支持 GET" });
  const path = url.pathname;

  if (path === "/api/health") return json(200, { ok: true, discogs: false });

  // Cloudflare Pages 部署时（存在 env.ASSETS）其它路径回落到静态资源
  if (env && env.ASSETS && !path.startsWith("/api/")) return env.ASSETS.fetch(request);

  if (path === "/api/music/search") {
    const provider = url.searchParams.get("provider") || "netease";
    if (provider !== "netease") {
      return json(400, { error: "该 Worker 只提供网易云元数据；Discogs 请在页面里填写个人 Token 直连" });
    }
    const q = (url.searchParams.get("q") || "").slice(0, 120);
    const type = url.searchParams.get("type") || "song";
    const limit = Number(url.searchParams.get("limit")) || 20;
    const offset = Number(url.searchParams.get("offset")) || 0;
    try {
      const data = await searchNetease({ q, type, limit, offset });
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=120", ...CORS },
      });
    } catch (err) {
      return json(502, { error: err?.message || "搜索失败" });
    }
  }

  if (path === "/api/music/album") {
    const id = url.searchParams.get("id") || "";
    try {
      const data = await getNeteaseAlbum(id);
      return new Response(JSON.stringify(data), {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=600", ...CORS },
      });
    } catch (err) {
      return json(502, { error: err?.message || "获取专辑失败" });
    }
  }

  if (path === "/api/music/image") {
    const target = url.searchParams.get("url") || "";
    if (!isAllowedImageUrl(target)) return json(403, { error: "图片地址不在白名单（仅允许 *.music.126.net / *.discogs.com）" });
    try {
      const up = await fetch(target, {
        headers: { "User-Agent": "Mozilla/5.0 MusicTable/0.2", Referer: "https://music.163.com/" },
        redirect: "manual",
        cf: { cacheEverything: true, cacheTtl: 86400 },
      });
      if (up.status >= 300 && up.status < 400) return json(502, { error: "图片上游发生重定向，已拒绝" });
      if (!up.ok) return json(up.status, { error: `上游图片错误 ${up.status}` });
      const type = up.headers.get("content-type") || "";
      if (!/^image\/(jpeg|jpg|png|webp|gif|avif)/i.test(type)) return json(415, { error: "上游不是图片" });
      const len = Number(up.headers.get("content-length") || 0);
      if (len > IMAGE_MAX_BYTES) return json(413, { error: "图片过大" });
      const buf = new Uint8Array(await up.arrayBuffer());
      if (buf.byteLength > IMAGE_MAX_BYTES) return json(413, { error: "图片过大" });
      return new Response(buf, {
        status: 200,
        headers: {
          "Content-Type": type,
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          ...CORS,
        },
      });
    } catch (err) {
      return json(502, { error: err?.message || "图片代理失败" });
    }
  }

  return json(404, { error: "接口不存在" });
}

export default {
  async fetch(request, env) {
    const key = request.method === "GET" ? request.url : "";
    if (key) {
      const hit = cache.get(key);
      if (hit && hit.exp > Date.now()) return hit.res.clone();
    }
    const res = await handle(request, env);
    if (key && res.status === 200) {
      cache.set(key, { exp: Date.now() + CACHE_MS, res: res.clone() });
      if (cache.size > 200) cache.delete(cache.keys().next().value);
    }
    return res;
  },
};
