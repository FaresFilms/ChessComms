import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { aiCommentaryPlugin } from './vite-ai-commentary';
import { gamesStorePlugin } from './vite-games-store';
import { localChessPlugin } from './vite-local-chess';

function productionPreviewPlugin(): Plugin {
  return {
    name: 'production-preview-hardening',
    configurePreviewServer(server) {
      // Prevent Node 5s keep-alive vs Digital Ocean Envoy 60s keep-alive race conditions
      if (server.httpServer && 'keepAliveTimeout' in server.httpServer) {
        server.httpServer.keepAliveTimeout = 65_000;
        server.httpServer.headersTimeout = 66_000;
      }

      const indexPath = path.resolve(process.cwd(), 'dist', 'index.html');
      let cachedIndexHtml: Buffer | null = null;
      const getIndexHtml = (): Buffer | null => {
        if (!cachedIndexHtml && fs.existsSync(indexPath)) {
          cachedIndexHtml = fs.readFileSync(indexPath);
        }
        return cachedIndexHtml;
      };

      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '/').split('?')[0];

        if (pathname.startsWith('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          next();
          return;
        }

        const isApi = pathname.startsWith('/api/');
        const hasFileExt =
          pathname !== '/' &&
          pathname !== '/index.html' &&
          /\.[a-zA-Z0-9]{1,8}$/.test(pathname);

        // Serve SPA HTML directly from memory so query strings (/?game=..., /?tab=analyze)
        // never stall in vite preview's fallback middleware behind DO App Platform ingress.
        if ((req.method === 'GET' || req.method === 'HEAD') && !isApi && !hasFileExt) {
          const html = getIndexHtml();
          if (html) {
            res.statusCode = 200;
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('Content-Length', String(html.length));
            res.setHeader('Cache-Control', 'no-cache');
            res.end(req.method === 'HEAD' ? undefined : html);
            return;
          }
        }

        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    productionPreviewPlugin(),
    localChessPlugin(),
    aiCommentaryPlugin(),
    gamesStorePlugin(),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'chess.js', 'chessground', 'lucide-react'],
        },
      },
    },
  },
  server: {
    host: true,
  },
  preview: {
    host: true,
    allowedHosts: true,
  },
});
