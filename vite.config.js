import { defineConfig } from "vite";
export default defineConfig({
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
