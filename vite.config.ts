import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // GitHub Pages ではリポジトリ名のパスで配信するので、ワークフローから VITE_BASE で渡す
  base: process.env['VITE_BASE'] ?? '/',
  plugins: [react()],
  worker: { format: 'es' },
  server: { port: 5173, strictPort: true },
});
