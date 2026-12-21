import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^three\/addons\/(.*)/, replacement: fileURLToPath(new URL("./vendor/examples/jsm/$1", import.meta.url)) },
      { find: /^three$/, replacement: fileURLToPath(new URL("./vendor/build/three.module.min.js", import.meta.url)) },
    ],
  },
  server: {
    proxy: {
      "/api/library": "http://127.0.0.1:4173",
      "/api/online": "http://127.0.0.1:4174",
      "/auth": "http://127.0.0.1:4174",
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
  },
});
