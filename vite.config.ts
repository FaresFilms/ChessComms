import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { localChessPlugin } from './vite-local-chess';

export default defineConfig({
  plugins: [react(), localChessPlugin()],
  server: {
    host: true,
  },
  preview: {
    host: true,
    allowedHosts: true,
  },
});
