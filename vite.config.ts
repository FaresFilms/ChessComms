import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { aiCommentaryPlugin } from './vite-ai-commentary';
import { gamesStorePlugin } from './vite-games-store';
import { localChessPlugin } from './vite-local-chess';

export default defineConfig({
  plugins: [react(), localChessPlugin(), aiCommentaryPlugin(), gamesStorePlugin()],
  server: {
    host: true,
  },
  preview: {
    host: true,
    allowedHosts: true,
  },
});
