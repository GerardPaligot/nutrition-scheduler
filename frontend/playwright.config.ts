import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: process.env.SMOKE_ORIGIN ?? 'http://localhost:8080',
    channel: process.env.SMOKE_BROWSER || undefined,
    trace: 'retain-on-failure',
  },
});
