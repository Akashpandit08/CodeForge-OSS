import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@omneaxa/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@omneaxa/ai-engine': path.resolve(__dirname, 'packages/ai-engine/src/index.ts'),
      '@omneaxa/mcp-generator': path.resolve(__dirname, 'packages/mcp-generator/src/index.ts'),
      '@omneaxa/intelligence': path.resolve(__dirname, 'packages/intelligence/src/index.ts'),
      '@omneaxa/manifest': path.resolve(__dirname, 'packages/manifest/src/index.ts'),
      '@omneaxa/scanner': path.resolve(__dirname, 'packages/scanner/src/index.ts'),
      '@omneaxa/parser-typescript': path.resolve(
        __dirname,
        'packages/parsers/typescript/src/index.ts',
      ),
      '@omneaxa/parser-python': path.resolve(__dirname, 'packages/parsers/python/src/index.ts'),
      '@omneaxa/parser-go': path.resolve(__dirname, 'packages/parsers/go/src/index.ts'),
      '@omneaxa/parser-java': path.resolve(__dirname, 'packages/parsers/java/src/index.ts'),
      '@omneaxa/parser-rust': path.resolve(__dirname, 'packages/parsers/rust/src/index.ts'),
      '@omneaxa/parser-csharp': path.resolve(__dirname, 'packages/parsers/csharp/src/index.ts'),
      '@omneaxa/framework-detectors': path.resolve(
        __dirname,
        'packages/framework-detectors/src/index.ts',
      ),
      '@omneaxa/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@omneaxa/runtime': path.resolve(__dirname, 'packages/runtime/src/index.ts'),
      '@omneaxa/mcp-client': path.resolve(__dirname, 'packages/mcp-client/src/index.ts'),
      '@omneaxa/testing': path.resolve(__dirname, 'packages/testing/src/index.ts'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/**/*.test.ts', 'packages/**/tests/**/*.test.ts', 'apps/**/tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'examples/**'],
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      exclude: ['**/dist/**', '**/node_modules/**', 'examples/**', 'tests/**'],
    },
  },
});
