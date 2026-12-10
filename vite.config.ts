import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative base so dist/ works on GitHub Pages project sites and any sub-path.
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: false, emptyOutDir: true },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 60_000,
  },
});
