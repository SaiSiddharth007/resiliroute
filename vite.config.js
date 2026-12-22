import { defineConfig } from 'vite';

// Local dev: serve /api/* through the same handlers Vercel runs in production.
function apiDevServer() {
  return {
    name: 'resiliroute-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url.startsWith('/api/')) return next();
        // the TomTom key only exists on the live site: RR_TRAFFIC_FROM=<site> borrows its traffic for local work
        if (process.env.RR_TRAFFIC_FROM && req.url.startsWith('/api/traffic')) {
          const r = await fetch(process.env.RR_TRAFFIC_FROM + req.url);
          res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || '', 'Cache-Control': r.headers.get('cache-control') || '' });
          return res.end(Buffer.from(await r.arrayBuffer()));
        }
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
