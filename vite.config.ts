import { defineConfig } from "vite";

export default defineConfig({
  worker: { format: "es" },
  build: {
    target: "es2022",
    // The engine is one large module; it only loads when someone generates.
    chunkSizeWarningLimit: 3000,
  },
});
