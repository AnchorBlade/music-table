# 音乐喜好表（music-table）

一个可自定义主标题、副标题、格子表头与格内文字的卡片网格音乐表，支持从网易云音乐与 Discogs 检索并填入歌曲/专辑/艺人，最后导出高清图片。纯前端数据存储在浏览器本地（localStorage + IndexedDB），无账号、无数据库。

## 功能

- 卡片网格布局：默认 4 行 × 6 列，可调 1–8 行/列
- 主标题、副标题各自支持左 / 中 / 右对齐；格子表头固定居中
- 搜索音乐：网易云（歌曲 / 专辑 / 艺人）与 Discogs（Master 专辑）
- 选中后自动下载封面、裁成 1:1 并存入 IndexedDB；支持手动改文字与清空
- 导出 PNG / JPG、导入导出 JSON、重置

## 两种运行模式

| 模式 | 说明 |
|---|---|
| **本地服务端模式** | `node server/index.mjs`，自带 BFF：网易云 GET 搜索/专辑详情、Discogs 搜索、图片代理。功能最完整 |
| **静态托管模式（GitHub Pages）** | 纯前端产物，无 BFF。网易云改用公开镜像 API（VK 音乐 / GD Studio，只有单曲检索且不稳定），封面经 wsrv.nl 代理；Discogs 用浏览器直连并需在“更多 → 设置 Discogs Token”填 Token |
| **Worker 模式（推荐，无需本地）** | 把 [worker/index.mjs](worker/index.mjs) 部署为 Cloudflare Worker（免费），在页面“更多 → 自定义 API 地址”填入 `https://<worker 域名>/api/`。Worker 只转发网易云「歌曲/专辑/艺人」元数据与封面，不含音频地址、登录或加密逻辑 |

前端启动时会探测 `<base>api/health`：可用则走本地 BFF，否则自动进入静态模式。静态模式下也可以在“更多 → 自定义 API 地址”填入一个自己部署的 BFF 地址（如 `https://your-server.example.com/api/`）切回完整模式。

### 部署网易云数据 Worker（不需要本地服务）

[worker/index.mjs](worker/index.mjs) 是单文件 Worker，接口路径与字段映射照搬（借鉴）自 Cloudy 的 cloudy-netease 插件：GET `music.163.com/api/cloudsearch/pc` 与 `/api/v1/album/{id}`，普通 UA/Referer 即可，不需要 eapi/weapi 加密，不涉及音源/播放地址。

方式一（控制台粘贴，最快）：

1. 打开 Cloudflare 控制台 → **Workers & Pages** → **Create** → **Create Worker**，起个名字（如 `music-table-api`）→ Deploy。
2. 点 **Edit code**，把 `worker/index.mjs` 全文粘贴进去 → Deploy。
3. 浏览器访问 `https://<你的 worker 域名>/api/health` 应返回 `{"ok":true,"discogs":false}`。
4. 打开 music-table 页面 → 「更多 → 自定义 API 地址」填 `https://<你的 worker 域名>/api/` → 保存并刷新。之后网易云搜索即可用「歌曲 / 专辑 / 艺人」三类检索与专辑详情，封面也走 Worker 代理。

方式二（wrangler）：

```bash
npm i -g wrangler
wrangler login                       # 或 export CLOUDFLARE_API_TOKEN=...
cd worker && wrangler deploy
```

### 本地运行

```bash
npm install --ignore-scripts
node server/index.mjs          # http://127.0.0.1:5192
# 或
npm start
# 或双击 start.cmd / 运行 .\start.ps1
```

开发模式（需要本机可正常 spawn esbuild）：`npm run dev` → Vite 5190，`/api` 代理到 5192。

### 构建静态版本

```bash
npm run build        # 产物在 dist/
```

构建使用 `base: "./"`，所以 `dist/` 既可放在根路径，也可挂在 GitHub Pages 项目页的 `/<repo>/` 子路径下。

## 部署到 GitHub Pages

1. 在 GitHub 新建仓库（例如 `music-table`），把本目录推送上去（默认分支 `main` 或 `master` 均可）。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。
3. 推送后 [.github/workflows/deploy.yml](.github/workflows/deploy.yml) 会自动 `npm ci` + `npm run build` 并发布 `dist/`。
4. 访问 `https://<你的用户名>.github.io/<仓库名>/`。

注意事项：

- 工作流用 `npm ci`，因此 `package-lock.json` 必须与 `package.json` 一致（已提交）。
- 静态模式依赖的公开镜像（`api.vkeys.cn`、`music-api.gdstudio.xyz`）与 `wsrv.nl` 为第三方服务，稳定性与可用性随时间变化；镜像不可用时页面会提示并可改用自定义 API 地址。
- Discogs 浏览器直连需要 Token（在页面“更多 → 设置 Discogs Token”中填入，仅存本机浏览器）。

## 环境变量（本地服务端模式可选）

在项目根目录创建 `.env.local`：

```
DISCOGS_TOKEN=your_discogs_token
# 或 DISCOGS_CONSUMER_KEY / DISCOGS_CONSUMER_SECRET
```

未配置时 Discogs 搜索返回 503 提示，网易云与手动编辑不受影响。

## 数据源说明

- **网易云**：本地模式用洛雪同款 eapi 加密调用 `/api/cloudsearch/pc` 与 `/api/v1/album/{id}`；静态模式用公开镜像（单曲搜索）。封面 `*.music.126.net` 带 `ACAO: *`，静态模式仍统一经 wsrv.nl 代理以保证 Canvas 可读。
- **Discogs**：`/database/search?type=master`。
