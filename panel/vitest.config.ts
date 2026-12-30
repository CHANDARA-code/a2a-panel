import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    css: false,
    testTimeout: 20000,
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov", "json-summary"],
      reportsDirectory: "../coverage/panel",
      include: ["src/**/*.{ts,tsx}", "miniapp/src/**/*.{ts,tsx}"],
      exclude: ["src/__tests__/**", "src/test/**", "src/main.tsx", "miniapp/src/__tests__/**", "miniapp/src/main.tsx"],
      thresholds: {
        lines: 35,
      },
    },
  },
});
