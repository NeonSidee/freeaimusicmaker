import { LANGS } from "./src/i18n/strings.ts";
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
        ...Object.fromEntries(LANGS.map((l) => [l, resolve(__dirname, `${l}/index.html`)])),
        howItWorks: resolve(__dirname, "how-it-works/index.html"),
        terms: resolve(__dirname, "terms/index.html"),
        blogNoSignup: resolve(__dirname, "blog/free-ai-music-no-signup/index.html"),
      },
    },
  },
});
