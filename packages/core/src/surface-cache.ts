import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { CODEFORGE_DIR, CodeForgeError, ConfigError, type ParsedFileResult } from '@codeforge/shared';

export class ScanInterruptedError extends CodeForgeError {
  public readonly completedCount: number;
  public readonly pendingCount: number;
  public readonly surfaceCachePath: string;

  constructor(options: {
    message: string;
    completedCount: number;
    pendingCount: number;
    surfaceCachePath: string;
  }) {
    super(options.message, 'SCAN_INTERRUPTED');
    this.name = 'ScanInterruptedError';
    this.completedCount = options.completedCount;
    this.pendingCount = options.pendingCount;
    this.surfaceCachePath = options.surfaceCachePath;
  }
}

export const SURFACE_CACHE_VERSION = '1.0' as const;
export const SURFACE_CACHE_FILE_NAME = 'surface-cache.json';
export const SURFACE_CACHE_LOCK_NAME = 'surface-cache.lock';

export interface SurfaceCacheEntry {
  sha256: string;
  sizeBytes: number;
  mtimeMs?: number;
  parsed: ParsedFileResult;
}

export interface SurfaceCacheData {
  version: typeof SURFACE_CACHE_VERSION;
  codeforgeVersion: string;
  configFingerprint: string;
  status: 'complete' | 'partial';
  updatedAt: string;
  pendingFiles: string[];
  files: Record<string, SurfaceCacheEntry>;
}

export function computeScannerConfigFingerprint(input: {
  languages: readonly string[];
  scanDirs: readonly string[];
  ignoredDirs: readonly string[];
  maxFileSizeBytes: number;
}): string {
  const normalized = {
    languages: [...input.languages].sort(),
    scanDirs: [...input.scanDirs].sort(),
    ignoredDirs: [...input.ignoredDirs].sort(),
    maxFileSizeBytes: input.maxFileSizeBytes,
  };
  return createHash('sha256').update(JSON.stringify(normalized), 'utf8').digest('hex');
}

function isValidParsedFileResult(val: unknown): val is ParsedFileResult {
  if (typeof val !== 'object' || val === null) return false;
  const obj = val as Record<string, unknown>;
  return (
    typeof obj.file === 'object' &&
    obj.file !== null &&
    Array.isArray(obj.functions) &&
    Array.isArray(obj.classes) &&
    Array.isArray(obj.endpoints) &&
    Array.isArray(obj.imports)
  );
}

function isValidSurfaceCache(val: unknown): val is SurfaceCacheData {
  if (typeof val !== 'object' || val === null) return false;
  const obj = val as Record<string, unknown>;
  if (obj.version !== SURFACE_CACHE_VERSION) return false;
  if (typeof obj.codeforgeVersion !== 'string' || typeof obj.configFingerprint !== 'string') {
    return false;
  }
  if (obj.status !== 'complete' && obj.status !== 'partial') return false;
  if (typeof obj.updatedAt !== 'string' || !Array.isArray(obj.pendingFiles)) return false;
  if (typeof obj.files !== 'object' || obj.files === null) return false;
  for (const entry of Object.values(obj.files as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null) return false;
    const e = entry as Record<string, unknown>;
    if (typeof e.sha256 !== 'string' || typeof e.sizeBytes !== 'number') return false;
    if (e.mtimeMs !== undefined && typeof e.mtimeMs !== 'number') return false;
    if (!isValidParsedFileResult(e.parsed)) return false;
  }
  return true;
}

export function getSurfaceCachePath(projectRoot: string): string {
  return path.join(projectRoot, CODEFORGE_DIR, SURFACE_CACHE_FILE_NAME);
}

export function hashSourceFingerprint(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export function parseDurationToMs(raw: string): number {
  const trimmed = raw.trim().toLowerCase();
  const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/);
  if (!match?.[1]) {
    throw new ConfigError(
      `Invalid duration "${raw}" for --max-time. Examples: 500ms, 10s, 5m, 1h.`,
    );
  }
  const value = Number.parseFloat(match[1]);
  const unit = match[2] ?? 'ms';
  const multiplier =
    unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000;
  const ms = Math.floor(value * multiplier);
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new ConfigError(`Duration "${raw}" must be greater than 0.`);
  }
  return ms;
}

export interface LoadedSurfaceCache {
  cache: SurfaceCacheData | null;
  warning?: string;
}

export async function loadSurfaceCache(projectRoot: string): Promise<LoadedSurfaceCache> {
  const cachePath = getSurfaceCachePath(projectRoot);
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsedJson: unknown = JSON.parse(raw);
    if (!isValidSurfaceCache(parsedJson)) {
      return {
        cache: null,
        warning: `Surface cache at ${cachePath} is incompatible or incomplete; performing fresh scan.`,
      };
    }
    return { cache: parsedJson };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { cache: null };
    }
    return {
      cache: null,
      warning: `Surface cache at ${cachePath} is corrupted (${
        err instanceof Error ? err.message : String(err)
      }); performing fresh scan.`,
    };
  }
}

export async function saveSurfaceCacheAtomic(
  projectRoot: string,
  cache: SurfaceCacheData,
): Promise<string> {
  if (!isValidSurfaceCache(cache)) {
    throw new ConfigError('Refusing to write invalid surface cache payload.');
  }
  const dirPath = path.join(projectRoot, CODEFORGE_DIR);
  const cachePath = getSurfaceCachePath(projectRoot);
  const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`;

  await fs.mkdir(dirPath, { recursive: true });
  try {
    await fs.writeFile(tmpPath, `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
    await fs.rename(tmpPath, cachePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
  return cachePath;
}

export async function withSurfaceCacheLock<T>(
  projectRoot: string,
  fn: () => Promise<T>,
  options: { timeoutMs?: number; staleLockMs?: number } = {},
): Promise<T> {
  const dirPath = path.join(projectRoot, CODEFORGE_DIR);
  const lockPath = path.join(dirPath, SURFACE_CACHE_LOCK_NAME);
  const timeoutMs = options.timeoutMs ?? 5_000;
  const staleLockMs = options.staleLockMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;

  await fs.mkdir(dirPath, { recursive: true });

  while (true) {
    try {
      const handle = await fs.open(lockPath, 'wx');
      await handle.writeFile(
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }),
        'utf8',
      );
      await handle.close();
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }

      // Check if lock is stale and its owning PID is no longer alive
      try {
        const stat = await fs.stat(lockPath);
        if (Date.now() - stat.mtimeMs > staleLockMs) {
          let ownerAlive = false;
          try {
            const lockRaw = await fs.readFile(lockPath, 'utf8');
            const lockData = JSON.parse(lockRaw) as { pid?: number };
            if (typeof lockData.pid === 'number' && lockData.pid > 0) {
              try {
                process.kill(lockData.pid, 0);
                ownerAlive = true;
              } catch (killErr) {
                if ((killErr as NodeJS.ErrnoException)?.code === 'EPERM') {
                  ownerAlive = true;
                }
              }
            }
          } catch {
            // Unreadable lock payload -> treat as stale if past staleLockMs
          }
          if (!ownerAlive) {
            await fs.rm(lockPath, { force: true });
            continue;
          }
        }
      } catch {
        continue;
      }

      if (Date.now() >= deadline) {
        throw new ConfigError(
          `Another CodeForge scan is currently holding the cache lock at ${lockPath}. Retry shortly.`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  try {
    return await fn();
  } finally {
    await fs.rm(lockPath, { force: true }).catch(() => undefined);
  }
}
