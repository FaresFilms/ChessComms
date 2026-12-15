import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { aiCommentaryPlugin } from './vite-ai-commentary';
import { gamesStorePlugin } from './vite-games-store';
import { localChessPlugin } from './vite-local-chess';

function immutableAssetsPlugin(): Plugin {
  return {
    name: 'immutable-assets-headers',
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url || '').split('?')[0];
        if (url.startsWith('/assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (url === '/' || url === '/index.html') {
          res.setHeader('Cache-Control', 'no-cache');
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    immutableAssetsPlugin(),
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
