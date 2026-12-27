/// <reference types="vitest" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('commonjsHelpers') ||
            id.includes('vite/preload-helper') ||
            id.includes('tslib') ||
            id.includes('@babel/runtime')
          ) {
            return 'vendor-shared';
          }
          if (
            id.includes('/node_modules/.pnpm/react@') ||
            id.includes('/node_modules/.pnpm/react-dom@') ||
            id.includes('/node_modules/.pnpm/scheduler@') ||
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react';
          }
          if (
            id.includes('@uiw/react-codemirror') ||
            id.includes('@codemirror/') ||
            id.includes('@lezer/')
          ) {
            return 'vendor-codemirror';
          }
          if (id.includes('@glideapps/glide-data-grid')) {
            return 'vendor-grid';
          }
          if (id.includes('/i18next') || id.includes('/react-i18next')) {
            return 'vendor-i18n';
          }
          if (id.includes('/zod/') || id.includes('/node_modules/.pnpm/zod@')) {
            return 'vendor-zod';
          }
          if (id.includes('react-arborist')) {
            return 'vendor-tree';
          }
          if (
            id.includes('@radix-ui/') ||
            id.includes('lucide-react') ||
            id.includes('/sonner')
          ) {
            return 'vendor-ui';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    exclude: ["**/node_modules/**", "**/dist/**", "tests/playwright/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          setupFiles: ["./src/test/setup.ts"],
          include: ["src/**/*.test.tsx", "tests/e2e/**/*.test.tsx"],
        },
      },
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          setupFiles: ["./src/test/setup.ts"],
          include: ["src/**/*.test.ts"],
        },
      },
    ],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
