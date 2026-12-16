import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@nexus/shared-types': path.resolve(__dirname, 'packages/shared-types/src/index.ts'),
      '@nexus/provider-adapters': path.resolve(__dirname, 'packages/provider-adapters/src/index.ts'),
      '@nexus/ai-router': path.resolve(__dirname, 'packages/ai-router/src/index.ts'),
      '@nexus/tool-registry': path.resolve(__dirname, 'packages/tool-registry/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts', 'packages/**/*.test.ts', 'services/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
