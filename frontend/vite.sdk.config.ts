import { defineConfig } from "vite";

export default defineConfig({
  build: {
    outDir: "dist/sdk",
    emptyOutDir: false,
    lib: {
      entry: "../sdk/src/index.ts",
      name: "BrightconeReplay",
      formats: ["iife"],
      fileName: () => "brightcone.js",
    },
  },
});
