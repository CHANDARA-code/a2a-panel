import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "miniapp",
  base: "/",
  plugins: [react()],
  build: {
    outDir: "../dist/miniapp",
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: {
      polyfill: false,
    },
  },
});
