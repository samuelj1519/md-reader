import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    restoreMocks: true,
    typecheck: {
      include: ['src/**/*.test-d.ts'],
    },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.{test,spec}.ts', 'src/**/*.test-d.ts', 'src/**/index.ts'],
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'artifacts/coverage',
    },
  },
});
