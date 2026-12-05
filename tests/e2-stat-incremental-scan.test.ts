import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CODEFORGE_VERSION,
  ScanInterruptedError,
  getSurfaceCachePath,
  scanProject,
} from '@codeforge/core';
import { saveConfig, createDefaultConfig } from '@codeforge/shared';

const tempDirs: string[] = [];

async function makeTempDir(prefix = 'cf-e2-'): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('E2 — Stat-First Incremental Discovery', () => {
  it('skips file reads and hashing on unchanged files during incremental discovery', async () => {
    const dir = await makeTempDir();
    await mkdir(path.join(dir, 'src'), { recursive: true });
    await writeFile(path.join(dir, 'src', 'a.ts'), 'export function a(): number { return 1; }\n', 'utf8');
    await writeFile(path.join(dir, 'src', 'b.ts'), 'export function b(): number { return 2; }\n', 'utf8');

    const cold = await scanProject({ projectRoot: dir, discover: false });
    expect(cold.cacheStats?.reparsedFiles).toBe(2);
    expect(cold.cacheStats?.filesRead).toBe(2);
    expect(cold.cacheStats?.filesHashed).toBe(2);

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.reusedFiles).toBe(2);
    expect(incr.cacheStats?.reparsedFiles).toBe(0);
    expect(incr.cacheStats?.filesMetadataSkipped).toBe(2);
    expect(incr.cacheStats?.filesRead).toBe(0);
    expect(incr.cacheStats?.filesHashed).toBe(0);
  });

  it('invalidates cache when file size changes', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'index.ts');
    await writeFile(filePath, 'export function f(): number { return 1; }\n', 'utf8');

    await scanProject({ projectRoot: dir, discover: false });
    await writeFile(filePath, 'export function f(): number { return 10000; }\n', 'utf8');

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.reparsedFiles).toBe(1);
    expect(incr.cacheStats?.filesRead).toBe(1);
    expect(incr.cacheStats?.filesHashed).toBe(1);
  });

  it('invalidates cache when file mtime changes even if size is identical', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'index.ts');
    await writeFile(filePath, 'export function f(): number { return 1; }\n', 'utf8');

    await scanProject({ projectRoot: dir, discover: false });
    const origStat = await stat(filePath);
    // Same-size edit with updated mtime
    await writeFile(filePath, 'export function f(): number { return 2; }\n', 'utf8');
    await utimes(filePath, origStat.atime, new Date(origStat.mtimeMs + 5000));

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.reparsedFiles).toBe(1);
    expect(incr.cacheStats?.filesRead).toBe(1);
    expect(incr.cacheStats?.filesHashed).toBe(1);
  });

  it('detects same-size edits with restored timestamps when verifyContent is true', async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, 'index.ts');
    const origText = 'export function alpha(): number { return 1; }\n';
    await writeFile(filePath, origText, 'utf8');
    // Normalize to integer-ms timestamp before baseline scan so utimes restores exact mtimeMs
    const fixedTime = new Date(Math.floor(Date.now() / 1000) * 1000);
    await utimes(filePath, fixedTime, fixedTime);

    await scanProject({ projectRoot: dir, discover: false });
    const origStat = await stat(filePath);

    // Same-size edit + restore exact integer-ms timestamp
    const nextText = 'export function brava(): number { return 1; }\n';
    expect(Buffer.byteLength(nextText, 'utf8')).toBe(origStat.size);
    await writeFile(filePath, nextText, 'utf8');
    await utimes(filePath, fixedTime, fixedTime);

    // Fast stat-first mode skips it (documented trade-off)
    const fast = await scanProject({ projectRoot: dir, discover: true });
    expect(fast.cacheStats?.filesMetadataSkipped).toBe(1);
    expect(fast.manifest.functions[0]?.name).toBe('alpha');

    // Full content verification mode detects it via SHA-256
    const verified = await scanProject({ projectRoot: dir, discover: true, verifyContent: true });
    expect(verified.cacheStats?.filesRead).toBe(1);
    expect(verified.cacheStats?.filesHashed).toBe(1);
    expect(verified.cacheStats?.reparsedFiles).toBe(1);
    expect(verified.manifest.functions[0]?.name).toBe('brava');
  });

  it('handles deleted files cleanly on incremental scan', async () => {
    const dir = await makeTempDir();
    const aPath = path.join(dir, 'a.ts');
    const bPath = path.join(dir, 'b.ts');
    await writeFile(aPath, 'export function a(): number { return 1; }\n', 'utf8');
    await writeFile(bPath, 'export function b(): number { return 2; }\n', 'utf8');

    await scanProject({ projectRoot: dir, discover: false });
    await rm(bPath);

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.deletedFiles).toBe(1);
    expect(incr.cacheStats?.reusedFiles).toBe(1);
    expect(incr.manifest.files.map((f) => f.path)).toEqual(['a.ts']);
  });

  it('never bypasses symlink escape or sensitive file exclusions with metadata cache', async () => {
    const dir = await makeTempDir();
    const outsideDir = await makeTempDir('cf-outside-');
    const outsideFile = path.join(outsideDir, 'secret.ts');
    await writeFile(outsideFile, 'export const leaked = true;\n', 'utf8');
    await writeFile(path.join(dir, 'ok.ts'), 'export function ok(): number { return 1; }\n', 'utf8');
    await writeFile(path.join(dir, '.env'), 'SECRET=123\n', 'utf8');

    try {
      await symlink(outsideFile, path.join(dir, 'escape.ts'));
    } catch {
      // Windows without Developer Mode may disallow symlinks; sensitive file check still runs
    }

    await scanProject({ projectRoot: dir, discover: false });
    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.manifest.files.map((f) => f.path)).toEqual(['ok.ts']);
    expect(incr.skippedFiles.some((s) => s.reason === 'sensitive')).toBe(true);
  });

  it('invalidates cache when scanner configuration fingerprint changes', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, 'a.ts'), 'export function a(): number { return 1; }\n', 'utf8');
    const cfg = createDefaultConfig('demo');
    await saveConfig(dir, cfg);

    await scanProject({ projectRoot: dir, discover: false });
    // Change maxFileSizeBytes in config -> fingerprint changes
    cfg.maxFileSizeBytes = 512 * 1024;
    await saveConfig(dir, cfg);

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.filesMetadataSkipped).toBe(0);
    expect(incr.cacheStats?.filesRead).toBe(1);
    expect(incr.cacheStats?.filesHashed).toBe(1);
    expect(incr.warnings.some((w) => w.includes('configuration changed'))).toBe(true);
  });

  it('supports resume after interruption with stat-first cache', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, 'a.ts'), 'export function a(): number { return 1; }\n', 'utf8');
    await writeFile(path.join(dir, 'b.ts'), 'export function b(): number { return 2; }\n', 'utf8');
    await writeFile(path.join(dir, 'c.ts'), 'export function c(): number { return 3; }\n', 'utf8');

    const controller = new AbortController();
    let parsedCount = 0;
    await expect(
      scanProject({
        projectRoot: dir,
        signal: controller.signal,
        onBeforeParseFile: () => {
          parsedCount += 1;
          if (parsedCount === 2) controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(ScanInterruptedError);

    const resumed = await scanProject({ projectRoot: dir, resume: true });
    expect(resumed.cacheStats?.reusedFiles).toBe(2);
    expect(resumed.cacheStats?.reparsedFiles).toBe(1);
    expect(resumed.manifest.files).toHaveLength(3);
  });

  it('is backward-compatible with legacy surface-cache.json entries lacking mtimeMs', async () => {
    const dir = await makeTempDir();
    await writeFile(path.join(dir, 'a.ts'), 'export function a(): number { return 1; }\n', 'utf8');

    await scanProject({ projectRoot: dir, discover: false });
    const cachePath = getSurfaceCachePath(dir);
    const raw = JSON.parse(await readFile(cachePath, 'utf8')) as {
      codeforgeVersion: string;
      files: Record<string, { mtimeMs?: number }>;
    };
    expect(raw.codeforgeVersion).toBe(CODEFORGE_VERSION);
    // Strip mtimeMs to simulate legacy cache format
    delete raw.files['a.ts']?.mtimeMs;
    await writeFile(cachePath, JSON.stringify(raw, null, 2), 'utf8');

    const incr = await scanProject({ projectRoot: dir, discover: true });
    expect(incr.cacheStats?.filesMetadataSkipped).toBe(0);
    expect(incr.cacheStats?.filesRead).toBe(1);
    expect(incr.cacheStats?.reusedFiles).toBe(1);

    // Verify mtimeMs is populated again after incremental scan
    const updated = JSON.parse(await readFile(cachePath, 'utf8')) as {
      files: Record<string, { mtimeMs?: number }>;
    };
    expect(typeof updated.files['a.ts']?.mtimeMs).toBe('number');
  });
});
