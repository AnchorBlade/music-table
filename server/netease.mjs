import { createCipheriv, createHash } from "node:crypto";

const EAPI_KEY = Buffer.from("e82ckenh8dichen8");
const EAPI_URL = "https://interface.music.163.com/eapi/batch";
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36";

/** 网易云 eapi 加密：MD5 校验 + AES-128-ECB */
export function eapi(url, payload) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const digest = createHash("md5")
    .update(`nobody${url}use${text}md5forencrypt`)
    .digest("hex");
  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  const cipher = createCipheriv("aes-128-ecb", EAPI_KEY, null);
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(data)),
    cipher.final(),
  ]);
  return { params: encrypted.toString("hex").toUpperCase() };
}

async function eapiCall(url, payload) {
  const res = await fetch(EAPI_URL, {
    method: "POST",
    headers: {
      "User-Agent": UA,
      origin: "https://music.163.com",
      Referer: "https://music.163.com/",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(eapi(url, payload)).toString(),
    signal: AbortSignal.timeout(12000),
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`网易云返回了非 JSON 响应（HTTP ${res.status}）`);
  }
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
    sourceUrl: `https://music.163.com/#/song?id=${s.id}`,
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
    sourceUrl: `https://music.163.com/#/album?id=${a.id}`,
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
    sourceUrl: `https://music.163.com/#/artist?id=${a.id}`,
  };
}

export async function searchNetease({ q, type = "song", limit = 20, offset = 0 }) {
  const query = String(q ?? "").trim();
  if (!query) throw new Error("搜索词不能为空");
  const kind = type in TYPE_MAP ? type : "song";
  const max = Math.min(Math.max(Number(limit) || 20, 1), 50);
  const body = await eapiCall("/api/cloudsearch/pc", {
    s: query,
    type: TYPE_MAP[kind],
    limit: max,
    total: true,
    offset: Math.max(Number(offset) || 0, 0),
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
  return { provider: "netease", kind, items, total: total ?? items.length, offset: Math.max(Number(offset) || 0, 0) };
}

export async function getNeteaseAlbum(id) {
  const albumId = String(id ?? "").trim();
  if (!/^\d+$/.test(albumId)) throw new Error("无效的专辑 id");
  const body = await eapiCall(`/api/v1/album/${albumId}`, {});
  if (body.code !== 200 || !body.album) {
    throw new Error(body.message || body.msg || `获取专辑详情失败（code ${body.code}）`);
  }
  const a = body.album;
  return {
    provider: "netease",
    kind: "album",
    id: albumId,
    title: a.name ?? "",
    artists: (a.artists ?? [a.artist]).map((x) => x?.name).filter(Boolean),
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
    sourceUrl: `https://music.163.com/#/album?id=${albumId}`,
  };
}
