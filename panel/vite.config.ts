import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "/dashboard/",
  plugins: [react()],
  build: {
    outDir: "dist",
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react-dom") || id.includes("node_modules/react/")) return "vendor-react";
          if (id.includes("node_modules/@ant-design/icons")) return "vendor-icons";
          if (id.includes("node_modules/antd") || id.includes("node_modules/@ant-design")) return "vendor-antd";
          if (id.includes("node_modules/react-markdown") || id.includes("node_modules/remark-")) return "vendor-markdown";
          if (id.includes("node_modules/@xterm/")) return "vendor-xterm";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:5188",
        changeOrigin: true,
        headers: { Origin: "http://127.0.0.1:5188" },
      },
    },
  },
});
