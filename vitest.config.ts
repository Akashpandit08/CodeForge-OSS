import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@codeforge/shared': path.resolve(__dirname, 'packages/shared/src/index.ts'),
      '@codeforge/ai-engine': path.resolve(__dirname, 'packages/ai-engine/src/index.ts'),
      '@codeforge/mcp-generator': path.resolve(__dirname, 'packages/mcp-generator/src/index.ts'),
      '@codeforge/intelligence': path.resolve(__dirname, 'packages/intelligence/src/index.ts'),
      '@codeforge/manifest': path.resolve(__dirname, 'packages/manifest/src/index.ts'),
      '@codeforge/scanner': path.resolve(__dirname, 'packages/scanner/src/index.ts'),
      '@codeforge/parser-typescript': path.resolve(
        __dirname,
        'packages/parsers/typescript/src/index.ts',
      ),
      '@codeforge/parser-python': path.resolve(__dirname, 'packages/parsers/python/src/index.ts'),
      '@codeforge/parser-go': path.resolve(__dirname, 'packages/parsers/go/src/index.ts'),
      '@codeforge/parser-java': path.resolve(__dirname, 'packages/parsers/java/src/index.ts'),
      '@codeforge/parser-rust': path.resolve(__dirname, 'packages/parsers/rust/src/index.ts'),
      '@codeforge/parser-csharp': path.resolve(__dirname, 'packages/parsers/csharp/src/index.ts'),
      '@codeforge/framework-detectors': path.resolve(
        __dirname,
        'packages/framework-detectors/src/index.ts',
      ),
      '@codeforge/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@codeforge/runtime': path.resolve(__dirname, 'packages/runtime/src/index.ts'),
      '@codeforge/mcp-client': path.resolve(__dirname, 'packages/mcp-client/src/index.ts'),
      '@codeforge/testing': path.resolve(__dirname, 'packages/testing/src/index.ts'),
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
