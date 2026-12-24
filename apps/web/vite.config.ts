/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { '@vaultkit/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts') },
    // One React for the whole repo (the mobile app's Expo SDK pins 18.2).
    dedupe: ['react', 'react-dom']
  },
  server: {
    port: 5173,
    // Same-origin API in development, so the HttpOnly session cookies just work.
    proxy: { '/api': { target: process.env.VITE_API_PROXY ?? 'http://localhost:3001', changeOrigin: true } }
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 200
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: false
  }
});
