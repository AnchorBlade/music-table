// 用 Cloudflare Pages 的 Direct Upload API 把 worker/index.mjs 作为 Pages Function 部署
// （_worker.bundle 格式，等价于 `wrangler pages deploy` 对 _worker.js 的处理）。
// 用法（PowerShell）：
//   $env:CF_API_TOKEN="cfut_..."; $env:CF_ACCOUNT_ID="..."; $env:CF_PAGES_PROJECT="music-table-api"
//   node scripts/deploy-worker-pages.mjs
// 依赖：仓库 node_modules 里已安装 wrangler（提供 @cloudflare/workers-utils 的 BLAKE3 资源哈希实现），
//       并且已执行 npm install（不执行脚本）。
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// workers-utils 的包导出没有暴露 asset-hash 子路径，这里按文件路径动态导入
const { createFileHasher } = await import(
  pathToFileURL(join(ROOT, "node_modules", "@cloudflare", "workers-utils", "dist", "asset-hash.mjs")).href
);
const TOKEN = process.env.CF_API_TOKEN;
const ACCT = process.env.CF_ACCOUNT_ID;
const PROJECT = process.env.CF_PAGES_PROJECT || "music-table-api";
const API = "https://api.cloudflare.com/client/v4";
if (!TOKEN || !ACCT) {
  console.error("缺少 CF_API_TOKEN / CF_ACCOUNT_ID 环境变量");
  process.exit(1);
}

const auth = { Authorization: `Bearer ${TOKEN}` };
async function cf(path, init = {}) {
  const res = await fetch(API + path, { ...init, headers: { ...auth, ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!body.success) throw new Error(`${res.status} ${JSON.stringify(body.errors || body)}`);
  return body.result;
}

// 1. 准备待上传目录：index.html 静态页 + _worker.js（Pages Function 高级模式）
const staging = mkdtempSync(join(tmpdir(), "music-table-pages-"));
writeFileSync(
  join(staging, "index.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><title>music-table-api</title></head><body><p>music-table 网易云元数据代理：/api/health、/api/music/search、/api/music/album、/api/music/image</p></body></html>`,
);
writeFileSync(join(staging, "_worker.js"), readFileSync(join(ROOT, "worker", "index.mjs")));

const hasher = await createFileHasher();
const assets = ["index.html", "_worker.js"].map((name) => {
  const file = join(staging, name);
  return {
    path: "/" + name,
    content: readFileSync(file),
    contentType: name.endsWith(".html") ? "text/html" : "application/javascript",
    hash: hasher(file),
  };
});

// 2. 创建/确认 Pages 项目
try {
  await cf(`/accounts/${ACCT}/pages/projects/${PROJECT}`);
} catch {
  await cf(`/accounts/${ACCT}/pages/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: PROJECT, production_branch: "main" }),
  });
  console.log("created project", PROJECT);
}

// 3. 上传静态资源
const { jwt } = await cf(`/accounts/${ACCT}/pages/projects/${PROJECT}/upload-token`);
const jwtAuth = { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" };
await cf(`/pages/assets/upload`, {
  method: "POST",
  headers: jwtAuth,
  body: JSON.stringify(
    assets.map((a) => ({
      key: a.hash,
      value: a.content.toString("base64"),
      metadata: { contentType: a.contentType },
      base64: true,
    })),
  ),
});
await cf(`/pages/assets/upsert-hashes`, {
  method: "POST",
  headers: jwtAuth,
  body: JSON.stringify({ hashes: assets.map((a) => a.hash) }),
});

// 4. _worker.bundle：metadata + index.mjs 的 multipart 表单
const workerSource = readFileSync(join(ROOT, "worker", "index.mjs"), "utf8");
const inner = new FormData();
inner.append("metadata", new Blob([JSON.stringify({ main_module: "index.mjs" })], { type: "application/json" }), "metadata.json");
inner.append("index.mjs", new Blob([workerSource], { type: "application/javascript+module" }), "index.mjs");
const workerBundle = new Blob([await new Response(inner).arrayBuffer()], { type: "multipart/form-data" });

// 5. 创建部署
const manifest = JSON.stringify(Object.fromEntries(assets.map((a) => [a.path, a.hash])));
const form = new FormData();
form.append("manifest", manifest);
form.append("branch", "main");
form.append("commit_message", "Deploy music-table worker function");
form.append("_worker.bundle", new File([workerBundle], "_worker.bundle"));
form.append("_routes.json", new File([JSON.stringify({ version: 1, include: ["/api/*"], exclude: [] })], "_routes.json"));
const dep = await cf(`/accounts/${ACCT}/pages/projects/${PROJECT}/deployments`, { method: "POST", body: form });
console.log("deployment:", dep.id, dep.url);
rmSync(staging, { recursive: true, force: true });

for (let i = 0; i < 20; i++) {
  await new Promise((x) => setTimeout(x, 4000));
  const d = await cf(`/accounts/${ACCT}/pages/projects/${PROJECT}/deployments/${dep.id}`);
  const stage = d.latest_stage || {};
  console.log("stage:", stage.name, stage.status);
  if (stage.status === "success" || stage.status === "failure") break;
}
