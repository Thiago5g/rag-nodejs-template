import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Starting PostgreSQL in WASM takes a few seconds on a busy machine.
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    maxWorkers: 2,
  },
});
