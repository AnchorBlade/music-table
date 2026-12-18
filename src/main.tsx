import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { initApiEnv } from "./api";
import "./index.css";

// 先探测是否有本地 BFF（/api/health），再渲染；静态托管时自动回退到公开镜像
initApiEnv().finally(() => {
  createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
});
