import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  ScanInterruptedError,
  analyzeProject,
  getSurfaceCachePath,
  parseDurationToMs,
  scanProject,
  withSurfaceCacheLock,
} from '@codeforge/core';

const execFileAsync = promisify(execFile);
const CLI_ENTRY = path.resolve(process.cwd(), 'apps/cli/dist/index.js');

describe('Milestone 4 — Incremental Scan, Surface Cache & Resume', () => {
  it('parses --max-time duration formats and rejects invalid durations', () => {
    expect(parseDurationToMs('500ms')).toBe(500);
    expect(parseDurationToMs('10s')).toBe(10_000);
    expect(parseDurationToMs('2m')).toBe(120_000);
    expect(parseDurationToMs('1h')).toBe(3_600_000);
    expect(parseDurationToMs('250')).toBe(250);
    expect(() => parseDurationToMs('0s')).toThrow();
    expect(() => parseDurationToMs('invalid')).toThrow();
  });

  it('performs discovery scan, reuses cache when unchanged, and updates on add/modify/delete', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m4-inc-'));
    try {
      const fileA = path.join(tmpProj, 'a.ts');
      const fileB = path.join(tmpProj, 'b.ts');
      const fileC = path.join(tmpProj, 'c.ts');
      await writeFile(fileA, 'export function alpha(x: number): number { return x + 1; }\n', 'utf8');
      await writeFile(fileB, 'export function beta(y: string): string { return y.trim(); }\n', 'utf8');

      // 1. First full discovery scan via CLI
      const { stdout: cliOut } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'analyze',
        '--path',
        tmpProj,
        '--discover',
      ]);
      expect(cliOut).toContain('Surface Cache:');

      // 2. Repeated scan with no changes -> 100% reused
      const second = await analyzeProject({
        projectRoot: tmpProj,
        discover: true,
      });
      expect(second.aiExecuted).toBe(false);
      expect(second.cacheStats?.reusedFiles).toBe(2);
      expect(second.cacheStats?.reparsedFiles).toBe(0);
      expect(second.cacheStats?.deletedFiles).toBe(0);

      // 3. Single-file modification -> reparses only modified file
      await writeFile(
        fileA,
        'export function alpha(x: number): number { return x + 2; }\nexport function alphaTwo(): number { return 2; }\n',
        'utf8',
      );
      const third = await scanProject({ projectRoot: tmpProj, discover: true });
      expect(third.cacheStats?.reusedFiles).toBe(1);
      expect(third.cacheStats?.reparsedFiles).toBe(1);
      expect(third.manifest.functions.map((f) => f.name).sort()).toEqual([
        'alpha',
        'alphaTwo',
        'beta',
      ]);

      // 4. Add new file C and delete file B -> removes stale records
      await writeFile(fileC, 'export function gamma(): boolean { return true; }\n', 'utf8');
      await unlink(fileB);
      const fourth = await scanProject({ projectRoot: tmpProj, discover: true });
      expect(fourth.cacheStats?.deletedFiles).toBe(1);
      expect(fourth.cacheStats?.reparsedFiles).toBe(1);
      expect(fourth.cacheStats?.reusedFiles).toBe(1);
      expect(fourth.manifest.functions.map((f) => f.name).sort()).toEqual([
        'alpha',
        'alphaTwo',
        'gamma',
      ]);

      // 5. Deterministic output compared to fresh uncached scan
      const fresh = await scanProject({
        projectRoot: tmpProj,
        useSurfaceCache: false,
        saveManifest: false,
      });
      expect(fourth.manifest.functions.map((f) => f.id)).toEqual(
        fresh.manifest.functions.map((f) => f.id),
      );
      expect(fourth.manifest.files.map((f) => f.path)).toEqual(
        fresh.manifest.files.map((f) => f.path),
      );
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('saves partial checkpoint on --max-time / interruption and resumes cleanly without duplicates', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m4-resume-'));
    try {
      await writeFile(path.join(tmpProj, 'f1.ts'), 'export function one(): number { return 1; }\n', 'utf8');
      await writeFile(path.join(tmpProj, 'f2.ts'), 'export function two(): number { return 2; }\n', 'utf8');
      await writeFile(path.join(tmpProj, 'f3.ts'), 'export function three(): number { return 3; }\n', 'utf8');

      const controller = new AbortController();
      let parsedCount = 0;

      await expect(
        scanProject({
          projectRoot: tmpProj,
          signal: controller.signal,
          onBeforeParseFile: () => {
            parsedCount += 1;
            if (parsedCount === 2) {
              controller.abort();
            }
          },
        }),
      ).rejects.toBeInstanceOf(ScanInterruptedError);

      const cacheRaw = await readFile(getSurfaceCachePath(tmpProj), 'utf8');
      const cacheJson = JSON.parse(cacheRaw) as {
        status: string;
        pendingFiles: string[];
        files: Record<string, unknown>;
      };
      expect(cacheJson.status).toBe('partial');
      expect(Object.keys(cacheJson.files)).toEqual(['f1.ts', 'f2.ts']);
      expect(cacheJson.pendingFiles).toEqual(['f3.ts']);

      // Resume completes remaining files while reusing f1.ts and f2.ts
      const resumed = await analyzeProject({
        projectRoot: tmpProj,
        resume: true,
      });
      expect(resumed.cacheStats?.reusedFiles).toBe(2);
      expect(resumed.cacheStats?.reparsedFiles).toBe(1);
      expect(resumed.manifest.functions.map((f) => f.name).sort()).toEqual([
        'one',
        'three',
        'two',
      ]);

      // Max-time interruption via real timer threshold
      await expect(
        scanProject({
          projectRoot: tmpProj,
          useSurfaceCache: false,
          maxTimeMs: 1,
          onBeforeParseFile: async () => {
            await new Promise((r) => setTimeout(r, 15));
          },
        }),
      ).rejects.toBeInstanceOf(ScanInterruptedError);
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('recovers from corrupted cache and incompatible cache version, and enforces lock protection', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m4-corrupt-'));
    try {
      await writeFile(path.join(tmpProj, 'app.ts'), 'export function runApp(): void {}\n', 'utf8');
      await scanProject({ projectRoot: tmpProj, discover: true });

      const cachePath = getSurfaceCachePath(tmpProj);

      // Corrupted JSON
      await writeFile(cachePath, '{not-valid-json', 'utf8');
      const recovered = await scanProject({ projectRoot: tmpProj, discover: true });
      expect(recovered.warnings.some((w) => w.includes('corrupted'))).toBe(true);
      expect(recovered.cacheStats?.reparsedFiles).toBe(1);

      // Incompatible version
      const validRaw = JSON.parse(await readFile(cachePath, 'utf8')) as Record<string, unknown>;
      validRaw.version = '0.0-old';
      await writeFile(cachePath, JSON.stringify(validRaw), 'utf8');
      const migrated = await scanProject({ projectRoot: tmpProj, discover: true });
      expect(migrated.warnings.some((w) => w.includes('incompatible'))).toBe(true);
      expect(migrated.cacheStats?.reparsedFiles).toBe(1);

      // Concurrent lock protection
      await withSurfaceCacheLock(tmpProj, async () => {
        await expect(
          withSurfaceCacheLock(tmpProj, async () => undefined, { timeoutMs: 60 }),
        ).rejects.toThrow(/cache lock/i);
      });

      // Live process PID lock must NOT be broken even with staleLockMs=0
      await withSurfaceCacheLock(tmpProj, async () => {
        await expect(
          withSurfaceCacheLock(tmpProj, async () => undefined, {
            timeoutMs: 60,
            staleLockMs: 0,
          }),
        ).rejects.toThrow(/cache lock/i);
      });

      // CodeForge version mismatch invalidates cache entries
      const versionedRaw = JSON.parse(await readFile(cachePath, 'utf8')) as Record<string, unknown>;
      versionedRaw.codeforgeVersion = '0.0.1-stale';
      await writeFile(cachePath, JSON.stringify(versionedRaw), 'utf8');
      const revalidated = await scanProject({ projectRoot: tmpProj, discover: true });
      expect(revalidated.warnings.some((w) => w.includes('version mismatch'))).toBe(true);
      expect(revalidated.cacheStats?.reparsedFiles).toBe(1);

      // Scanner config change invalidates cache entries
      const configChanged = await scanProject({
        projectRoot: tmpProj,
        languages: ['typescript', 'python'],
        discover: true,
      });
      expect(configChanged.warnings.some((w) => w.includes('configuration changed'))).toBe(true);
      expect(configChanged.cacheStats?.reparsedFiles).toBe(1);

      // Renamed file removes old stale results and parses new path
      await rename(path.join(tmpProj, 'app.ts'), path.join(tmpProj, 'renamed.ts'));
      const afterRename = await scanProject({
        projectRoot: tmpProj,
        languages: ['typescript', 'python'],
        discover: true,
      });
      expect(afterRename.cacheStats?.deletedFiles).toBe(1);
      expect(afterRename.cacheStats?.reparsedFiles).toBe(1);
      expect(afterRename.manifest.files.map((f) => f.path)).toEqual(['renamed.ts']);

      // Resuming an already-complete cache does not duplicate records
      const resumeComplete = await scanProject({
        projectRoot: tmpProj,
        languages: ['typescript', 'python'],
        resume: true,
      });
      expect(resumeComplete.cacheStats?.reusedFiles).toBe(1);
      expect(resumeComplete.manifest.functions).toHaveLength(1);
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });
});
