// 网易云音乐元数据适配（仅歌曲/专辑/艺人信息与封面，不涉及音频地址、登录态或加密接口）
// 思路借鉴 nya-owo/cloudy-netease 的 src/search.ts：直接 GET music.163.com 的
// /api/cloudsearch/pc（type: 1 歌曲 / 10 专辑 / 100 艺人）与 /api/v1/album/{id}，
// 只需普通 UA 与 Referer，不需要 eapi/weapi 加密。
// 同时被本地 Node server 与 Cloudflare Worker 使用（只用标准 fetch）。

const SITE = "https://music.163.com";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

async function webGet(path, params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) qs.set(k, String(v));
  }
  const url = `${SITE}${path}${qs.toString() ? `?${qs}` : ""}`;
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Referer: `${SITE}/`, Accept: "application/json" },
    signal: AbortSignal.timeout(12000),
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
  return typeof url === "string" && url.startsWith("http://")
    ? `https://${url.slice(7)}`
    : url || "";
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

export async function searchNetease({ q, type = "song", limit = 20, offset = 0 }) {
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
  const total =
    kind === "song" ? r.songCount : kind === "album" ? r.albumCount : r.artistCount;
  return { provider: "netease", kind, items, total: total ?? items.length, offset: start };
}

export async function getNeteaseAlbum(id) {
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
