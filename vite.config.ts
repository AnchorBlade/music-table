import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base 使用相对路径：同一份构建产物既能挂在 GitHub Pages 的 /<repo>/ 子路径下，
// 也能由本地 `node server/index.mjs` 在根路径托管。
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: {
    port: 5190,
    strictPort: true,
    proxy: {
      "/api": { target: "http://127.0.0.1:5192", changeOrigin: true },
    },
  },
  build: { target: "es2020", outDir: "dist", emptyOutDir: true },
});
