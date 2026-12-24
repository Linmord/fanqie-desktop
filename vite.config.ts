import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { readFileSync } from 'fs';

const { version } = JSON.parse(readFileSync(path.resolve(__dirname, 'package.json'), 'utf-8'));

export default defineConfig({
  plugins: [react()],
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: 'dist',
  },
  server: {
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
    proxy: {
      '/drama-stream': 'http://127.0.0.1:8787',
      '/drama-source': 'http://127.0.0.1:8787',
      '/drama-cache': 'http://127.0.0.1:8787',
      '/drama-progress': 'http://127.0.0.1:8787',
      '/audio': 'http://127.0.0.1:8787',
      '/comic-img': 'http://127.0.0.1:8787',
      '/cover-img': 'http://127.0.0.1:8787',
      '/heic-img': 'http://127.0.0.1:8787',
      '/offline-cover': 'http://127.0.0.1:8787',
      '/offline-img': 'http://127.0.0.1:8787',
    },
  },
});
