import { defineConfig } from 'astro/config';

export default defineConfig({
  vite: { server: { proxy: { '/api': process.env.DEV_API_URL ?? 'http://127.0.0.1:8081' } } },
});
