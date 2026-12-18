const DISCOGS_API = "https://api.discogs.com";
const USER_AGENT = "MusicTable/0.1 +https://github.com/local/music-table";

function authHeaders() {
  const token = process.env.DISCOGS_TOKEN;
  const key = process.env.DISCOGS_CONSUMER_KEY;
  const secret = process.env.DISCOGS_CONSUMER_SECRET;
  const headers = { "User-Agent": USER_AGENT, Accept: "application/json" };
  if (token) headers.Authorization = `Discogs token=${token}`;
  else if (key && secret) headers.Authorization = `Discogs key=${key}, secret=${secret}`;
  return headers;
}

export function discogsConfigured() {
  return Boolean(process.env.DISCOGS_TOKEN) ||
    Boolean(process.env.DISCOGS_CONSUMER_KEY && process.env.DISCOGS_CONSUMER_SECRET);
}

export async function searchDiscogs({ q, type = "master", perPage = 20, page = 1 }) {
  const query = String(q ?? "").trim();
  if (!query) throw new Error("搜索词不能为空");
  if (!discogsConfigured()) {
    throw Object.assign(new Error("Discogs 未配置（需要环境变量 DISCOGS_TOKEN）"), { status: 503 });
  }
  const kind = ["master", "release", "artist", "label"].includes(type) ? type : "master";
  const url = new URL(`${DISCOGS_API}/database/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("type", kind);
  url.searchParams.set("per_page", String(Math.min(Math.max(Number(perPage) || 20, 1), 50)));
  url.searchParams.set("page", String(Math.max(Number(page) || 1, 1)));
  const res = await fetch(url, {
    headers: authHeaders(),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`Discogs 返回了非 JSON 响应（HTTP ${res.status}）`);
  }
  if (!res.ok) {
    const msg = body?.message || `Discogs 请求失败（HTTP ${res.status}）`;
    throw Object.assign(new Error(msg), { status: res.status === 429 ? 429 : res.status });
  }
  const items = (body.results ?? []).map((r) => {
    const [artist, ...titleParts] = String(r.title ?? "").split(" - ");
    const hasArtist = titleParts.length > 0;
    return {
      provider: "discogs",
      kind: r.type === "master" ? "master" : r.type === "release" ? "release" : r.type || kind,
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
      resourceUrl: r.resource_url ?? "",
      sourceUrl: r.uri ?? (r.type && r.id ? `https://www.discogs.com/${r.type}/${r.id}` : ""),
      masterId: r.master_id != null ? String(r.master_id) : undefined,
    };
  });
  return { provider: "discogs", kind, items, total: body.pagination?.items ?? items.length, page: body.pagination?.page ?? page };
}
