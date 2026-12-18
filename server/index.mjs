import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { searchNetease, getNeteaseAlbum } from "./netease.mjs";
import { searchDiscogs, discogsConfigured } from "./discogs.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PORT = Number(process.env.MUSIC_TABLE_API_PORT || 5192);

// 读取 .env.local（若存在）
for (const file of [".env.local", ".env"]) {
  const p = join(ROOT, file);
  if (existsSync(p) && typeof process.loadEnvFile === "function") {
    try { process.loadEnvFile(p); } catch { /* ignore malformed env */ }
  }
}

const ALLOWED_IMAGE_HOST_SUFFIXES = [
  ".music.126.net",
  ".discogs.com",
];
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function isAllowedImageUrl(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return ALLOWED_IMAGE_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  } catch {
    return false;
  }
}

// 简单内存缓存
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.promise;
  const promise = fn().catch((err) => { cache.delete(key); throw err; });
  cache.set(key, { at: Date.now(), promise });
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  return promise;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}

function errorStatus(err) {
  return typeof err?.status === "number" ? err.status : 502;
}

async function handleApi(req, res, url) {
  const path = url.pathname;

  if (path === "/api/health") {
    return sendJson(res, 200, { ok: true, discogs: discogsConfigured() });
  }

  if (path === "/api/music/search") {
    const provider = url.searchParams.get("provider") || "netease";
    const q = (url.searchParams.get("q") || "").slice(0, 120);
    const type = url.searchParams.get("type") || "song";
    const limit = Number(url.searchParams.get("limit")) || 20;
    const offset = Number(url.searchParams.get("offset")) || 0;
    try {
      let data;
      if (provider === "discogs") {
        data = await cached(`discogs:${type}:${q}:${limit}:${offset}`, () =>
          searchDiscogs({ q, type: type === "song" || type === "album" ? "master" : type, perPage: limit, page: Math.floor(offset / Math.max(limit, 1)) + 1 }));
      } else if (provider === "netease") {
        const neteaseType = ["song", "album", "artist"].includes(type) ? type : "song";
        data = await cached(`netease:${neteaseType}:${q}:${limit}:${offset}`, () =>
          searchNetease({ q, type: neteaseType, limit, offset }));
      } else {
        return sendJson(res, 400, { error: "未知数据源" });
      }
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, errorStatus(err), { error: err?.message || "搜索失败" });
    }
  }

  if (path === "/api/music/album") {
    const id = url.searchParams.get("id") || "";
    try {
      const data = await cached(`netease:album:${id}`, () => getNeteaseAlbum(id));
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, errorStatus(err), { error: err?.message || "获取专辑失败" });
    }
  }

  if (path === "/api/music/image") {
    const target = url.searchParams.get("url") || "";
    if (!isAllowedImageUrl(target)) {
      return sendJson(res, 403, { error: "图片地址不在白名单" });
    }
    try {
      const up = await fetch(target, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) MusicTable/0.1", Referer: "https://music.163.com/" },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (!up.ok) return sendJson(res, up.status, { error: `上游图片错误 ${up.status}` });
      const type = up.headers.get("content-type") || "";
      if (!/^image\/(jpeg|jpg|png|webp|gif|avif)/i.test(type)) {
        return sendJson(res, 415, { error: "上游不是图片" });
      }
      const len = Number(up.headers.get("content-length") || 0);
      if (len > IMAGE_MAX_BYTES) return sendJson(res, 413, { error: "图片过大" });
      const buf = Buffer.from(await up.arrayBuffer());
      if (buf.byteLength > IMAGE_MAX_BYTES) return sendJson(res, 413, { error: "图片过大" });
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Length": String(buf.byteLength),
        "Cache-Control": "public, max-age=86400",
        "Access-Control-Allow-Origin": "*",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(buf);
    } catch (err) {
      return sendJson(res, 502, { error: err?.message || "图片代理失败" });
    }
    return;
  }

  return sendJson(res, 404, { error: "接口不存在" });
}

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

function serveStatic(req, res, url) {
  const dist = join(ROOT, "dist");
  if (!existsSync(dist)) return sendJson(res, 404, { error: "尚未构建前端（npm run build）" });
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = normalize(join(dist, rel));
  if (!file.startsWith(dist)) return sendJson(res, 403, { error: "路径非法" });
  let target = file;
  if (!existsSync(target) || !statSync(target).isFile()) target = join(dist, "index.html");
  if (!existsSync(target)) return sendJson(res, 404, { error: "文件不存在" });
  const data = readFileSync(target);
  res.writeHead(200, {
    "Content-Type": MIME[extname(target).toLowerCase()] || "application/octet-stream",
    "Content-Length": String(data.byteLength),
  });
  res.end(data);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" });
      return res.end();
    }
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (req.method !== "GET" && req.method !== "HEAD") return sendJson(res, 405, { error: "仅支持 GET" });
    if (existsSync(join(ROOT, "dist"))) return serveStatic(req, res, url);
    return sendJson(res, 200, { ok: true, message: "MusicTable API 已启动；前端开发请访问 Vite 端口 5190" });
  } catch (err) {
    console.error("[server] 未处理异常:", err);
    if (!res.headersSent) sendJson(res, 500, { error: "服务器内部错误" });
    else res.end();
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`[music-table] API listening on http://127.0.0.1:${PORT}`);
});
