import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发时把 /api 转发到后端（默认 8700，可用环境变量 FLIPBOOK_API 改），这样前端不用填后端地址
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: process.env.FLIPBOOK_API ?? 'http://127.0.0.1:8700', changeOrigin: true, ws: true },
    },
  },
});
