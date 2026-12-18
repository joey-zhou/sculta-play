import { defineConfig } from "vite";

export default defineConfig({
  // 相对路径保证本地 127.0.0.1 与 GitHub Pages 子路径部署均可正常加载资源
  base: "./",
  build: {
    outDir: "dist/web",
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 750,
    rollupOptions: {
      output: {
        manualChunks: {
          three: ["three"],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/ws": {
        target: "ws://127.0.0.1:4173",
        ws: true,
      },
      "/api": {
        target: "http://127.0.0.1:4173",
      },
    },
  },
});
