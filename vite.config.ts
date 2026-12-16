import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  worker: { format: "es" },
  build: {
    target: "es2022",
    // The engine is one large module; it only loads when someone generates.
    chunkSizeWarningLimit: 3000,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        admin: resolve(__dirname, "admin.html"),
        es: resolve(__dirname, "es/index.html"),
        pt: resolve(__dirname, "pt/index.html"),
        fr: resolve(__dirname, "fr/index.html"),
        de: resolve(__dirname, "de/index.html"),
        howItWorks: resolve(__dirname, "how-it-works/index.html"),
        blogNoSignup: resolve(__dirname, "blog/free-ai-music-no-signup/index.html"),
      },
    },
  },
});
