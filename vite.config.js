import { defineConfig } from 'vite';

// Local dev: serve /api/* through the same handlers Vercel runs in production.
function apiDevServer() {
  return {
    name: 'resiliroute-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next();
        try {
          const mod = await server.ssrLoadModule('/api/index.js');
          await mod.default(req, res);
        } catch (e) {
          console.error(e);
          res.statusCode = 500;
          res.end(JSON.stringify({ error: e.message }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [apiDevServer()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { port: 5173 },
});
