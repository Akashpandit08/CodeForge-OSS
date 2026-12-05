import { promises as fs } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { ProjectScanner } from '@codeforge/scanner';
import { createTempProject } from '@codeforge/testing';
import { SecurityError } from '@codeforge/shared';

describe('ProjectScanner', () => {
  it('discovers TypeScript and Python files while ignoring default directories', async () => {
    const tmp = await createTempProject();
    try {
      await tmp.writeFile('src/index.ts', 'export const x = 1;\n');
      await tmp.writeFile('app/main.py', 'def hello():\n    return "hi"\n');
      await tmp.writeFile('node_modules/pkg/index.ts', 'export const ignored = true;\n');
      await tmp.writeFile('.venv/lib/site.py', 'x = 1\n');
      await tmp.writeFile('__pycache__/mod.py', 'x = 2\n');
      await tmp.writeFile('dist/bundle.ts', 'export const built = true;\n');

      const scanner = new ProjectScanner();
      const result = await scanner.discover({ projectRoot: tmp.rootDir });

      const paths = result.files.map((f) => f.relativePath);
      expect(paths).toEqual(['app/main.py', 'src/index.ts']);
    } finally {
      await tmp.cleanup();
    }
  });

  it('excludes sensitive files and binary files', async () => {
    const tmp = await createTempProject();
    try {
      await tmp.writeFile('src/app.ts', 'export function ok() { return true; }\n');
      await tmp.writeFile('.env', 'SECRET_KEY=supersecret\n');
      await tmp.writeFile('.env.production', 'API_KEY=12345\n');
      await tmp.writeFile('certs/private.key', '-----BEGIN PRIVATE KEY-----\n');
      await tmp.writeFile('certs/cert.pem', '-----BEGIN CERTIFICATE-----\n');
      await tmp.writeFile('credentials.json', '{"token":"abc"}\n');
      await tmp.writeFile('src/binary.ts', Buffer.from([0x00, 0x01, 0x02, 0x03]));

      const scanner = new ProjectScanner();
      const result = await scanner.discover({ projectRoot: tmp.rootDir });

      expect(result.files.map((f) => f.relativePath)).toEqual(['src/app.ts']);
      const skippedReasons = new Map(
        result.skippedFiles.map((s) => [s.relativePath, s.reason]),
      );
      expect(skippedReasons.get('.env')).toBe('sensitive');
      expect(skippedReasons.get('.env.production')).toBe('sensitive');
      expect(skippedReasons.get('certs/private.key')).toBe('sensitive');
      expect(skippedReasons.get('certs/cert.pem')).toBe('sensitive');
      expect(skippedReasons.get('credentials.json')).toBe('sensitive');
      expect(skippedReasons.get('src/binary.ts')).toBe('binary');
    } finally {
      await tmp.cleanup();
    }
  });

  it('skips files exceeding maxFileSizeBytes', async () => {
    const tmp = await createTempProject();
    try {
      await tmp.writeFile('src/small.ts', 'export const a = 1;\n');
      await tmp.writeFile('src/large.ts', 'export const big = "' + 'x'.repeat(2000) + '";\n');

      const scanner = new ProjectScanner();
      const result = await scanner.discover({
        projectRoot: tmp.rootDir,
        maxFileSizeBytes: 500,
      });

      expect(result.files.map((f) => f.relativePath)).toEqual(['src/small.ts']);
      expect(result.skippedFiles).toContainEqual(
        expect.objectContaining({
          relativePath: 'src/large.ts',
          reason: 'too_large',
        }),
      );
    } finally {
      await tmp.cleanup();
    }
  });

  it('prevents directory traversal in scanDirs', async () => {
    const tmp = await createTempProject();
    try {
      const scanner = new ProjectScanner();
      await expect(
        scanner.discover({
          projectRoot: tmp.rootDir,
          scanDirs: ['../outside'],
        }),
      ).rejects.toThrow(SecurityError);
    } finally {
      await tmp.cleanup();
    }
  });

  it('supports cancellation via AbortSignal', async () => {
    const tmp = await createTempProject();
    try {
      await tmp.writeFile('src/a.ts', 'export const a = 1;\n');
      const controller = new AbortController();
      controller.abort();

      const scanner = new ProjectScanner();
      await expect(
        scanner.discover({
          projectRoot: tmp.rootDir,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/cancelled/i);
    } finally {
      await tmp.cleanup();
    }
  });

  it('handles permission errors gracefully without crashing', async () => {
    const tmp = await createTempProject();
    try {
      const okPath = await tmp.writeFile('src/ok.ts', 'export const ok = 1;\n');
      const restrictedPath = await tmp.writeFile('src/restricted.ts', 'export const secret = 1;\n');

      const originalReadFile = fs.readFile.bind(fs);
      const spy = vi.spyOn(fs, 'readFile').mockImplementation(async (filePath, ...rest) => {
        if (String(filePath) === restrictedPath) {
          const err = new Error('EACCES: permission denied') as NodeJS.ErrnoException;
          err.code = 'EACCES';
          throw err;
        }
        return originalReadFile(filePath, ...(rest as []));
      });

      try {
        const scanner = new ProjectScanner();
        const result = await scanner.discover({ projectRoot: tmp.rootDir });
        expect(result.files.map((f) => f.absolutePath)).toEqual([okPath]);
        expect(result.skippedFiles).toContainEqual(
          expect.objectContaining({
            relativePath: 'src/restricted.ts',
            reason: 'permission_denied',
          }),
        );
        expect(result.warnings.some((w) => w.includes('src/restricted.ts'))).toBe(true);
      } finally {
        spy.mockRestore();
      }
    } finally {
      await tmp.cleanup();
    }
  });
});
