import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: import.meta.dirname,
  envDir: path.resolve(import.meta.dirname, '../..'),
  plugins: [react()],
  optimizeDeps: { include: ['jszip'] },
  server: {
    host: '127.0.0.1', port: 5173, strictPort: true,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**', '**/.codex/**'] },
    proxy: { '/api': { target: 'http://127.0.0.1:3001', ws: true }, '/health': 'http://127.0.0.1:3001' },
  },
  build: { outDir: '../../dist/web', emptyOutDir: true },
});
