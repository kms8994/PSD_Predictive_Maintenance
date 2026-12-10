import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 빌드 결과는 psd/web_dist에 둔다(저장소에 함께 올림 — 서버를 돌릴 땐 Node 없이 FastAPI만 있으면 된다).
// 개발 중(npm run dev)엔 /api를 FastAPI(8000)로 넘긴다.
export default defineConfig({
  plugins: [react()],
  build: { outDir: "../psd/web_dist", emptyOutDir: true },
  server: { port: 5173, proxy: { "/api": "http://127.0.0.1:8000" } },
});
