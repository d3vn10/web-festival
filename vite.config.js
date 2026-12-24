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
    host: "0.0.0.0",
    port: 3000,
    allowedHosts: true,
  },
  plugins: [
    {
      name: "webfest-api-fallback",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = req.url || "";
          if (url.startsWith("/api/") || url.startsWith("/auth/")) {
            res.statusCode = 404;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ error: "Not available in standalone mode" }));
            return;
          }
          next();
        });
      },
    },
  ],
  build: {
    target: "es2022",
    outDir: "dist",
  },
});
