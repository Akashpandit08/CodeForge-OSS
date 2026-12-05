import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  Logger,
  ScanProgressCallback,
  SupportedLanguage,
} from '@codeforge/shared';
import {
  DEFAULT_IGNORED_DIRS,
  ScannerError,
  SecurityError,
  createLogger,
  isBinaryContent,
  isPathInsideRoot,
  isSensitiveFile,
  normalizePath,
} from '@codeforge/shared';

export interface DiscoveredFile {
  absolutePath: string;
  relativePath: string;
  language: SupportedLanguage;
  sizeBytes: number;
  mtimeMs?: number;
  content: string;
  contentSkipped?: boolean;
}

export interface SkippedFile {
  relativePath: string;
  reason: 'too_large' | 'binary' | 'sensitive' | 'permission_denied' | 'symlink_escape' | 'read_error';
  detail?: string;
}

export interface ConfigFileInfo {
  name: string;
  relativePath: string;
  content: string;
}

export interface KnownFileMetadata {
  sizeBytes: number;
  mtimeMs?: number;
}

export interface ScanDiscoveryStats {
  filesRead: number;
  filesMetadataSkipped: number;
}

export interface ScanDiscoveryResult {
  projectRoot: string;
  files: DiscoveredFile[];
  configFiles: ConfigFileInfo[];
  skippedFiles: SkippedFile[];
  warnings: string[];
  stats?: ScanDiscoveryStats;
}

export interface ScannerOptions {
  projectRoot: string;
  scanDirs?: string[];
  ignoredDirs?: string[];
  languages?: SupportedLanguage[];
  maxFileSizeBytes?: number;
  knownFileMetadata?: ReadonlyMap<string, KnownFileMetadata>;
  verifyContent?: boolean;
  signal?: AbortSignal;
  onProgress?: ScanProgressCallback;
  logger?: Logger;
}

const EXTENSION_TO_LANGUAGE: Record<string, SupportedLanguage> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.py': 'python',
  '.go': 'go',
  '.java': 'java',
  '.rs': 'rust',
  '.cs': 'csharp',
};

const KNOWN_CONFIG_FILES = new Set([
  'package.json',
  'tsconfig.json',
  'requirements.txt',
  'pyproject.toml',
  'setup.py',
  'pipfile',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'cargo.toml',
]);

function getLanguageForFile(filePath: string): SupportedLanguage | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) {
    return null;
  }
  const ext = path.extname(lower);
  return EXTENSION_TO_LANGUAGE[ext] ?? null;
}

const PREFILTER_HEAD_BYTES = 65_536;

async function readHeadBytes(filePath: string, maxBytes: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const head = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(head, 0, maxBytes, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export class ProjectScanner {
  private readonly logger: Logger;

  constructor(logger?: Logger) {
    this.logger = logger ?? createLogger('warn');
  }

  async discover(options: ScannerOptions): Promise<ScanDiscoveryResult> {
    const resolvedRoot = await fs.realpath(path.resolve(options.projectRoot)).catch((err) => {
      throw new ScannerError(`Cannot resolve project root: ${options.projectRoot}`, err);
    });

    const rootStat = await fs.stat(resolvedRoot).catch((err) => {
      throw new ScannerError(`Cannot access project root: ${resolvedRoot}`, err);
    });

    if (!rootStat.isDirectory()) {
      throw new ScannerError(`Project root is not a directory: ${resolvedRoot}`);
    }

    const ignoredDirSet = new Set(options.ignoredDirs ?? DEFAULT_IGNORED_DIRS);
    const allowedLanguages = new Set<SupportedLanguage>(
      options.languages ?? ['typescript', 'python', 'go', 'java', 'rust', 'csharp'],
    );
    const maxFileSizeBytes = options.maxFileSizeBytes ?? 1024 * 1024;
    const scanDirs = options.scanDirs ?? ['.'];

    const files: DiscoveredFile[] = [];
    const configFiles: ConfigFileInfo[] = [];
    const skippedFiles: SkippedFile[] = [];
    const warnings: string[] = [];
    const visitedRealDirs = new Set<string>();
    const seenRelativePaths = new Set<string>();
    let filesRead = 0;
    let filesMetadataSkipped = 0;

    const checkAborted = (): void => {
      if (options.signal?.aborted) {
        throw new ScannerError('Scan cancelled by user or caller.');
      }
    };

    const walkDir = async (currentDir: string): Promise<void> => {
      checkAborted();

      let realDir: string;
      try {
        realDir = await fs.realpath(currentDir);
      } catch (err) {
        warnings.push(`Failed to resolve directory ${currentDir}: ${(err as Error).message}`);
        return;
      }

      if (!isPathInsideRoot(resolvedRoot, realDir)) {
        warnings.push(`Skipped directory outside project root: ${currentDir}`);
        return;
      }

      if (visitedRealDirs.has(realDir)) {
        return;
      }
      visitedRealDirs.add(realDir);

      let entries;
      try {
        entries = await fs.readdir(realDir, { withFileTypes: true });
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EACCES' || code === 'EPERM') {
          const rel = normalizePath(path.relative(resolvedRoot, realDir) || '.');
          warnings.push(`Permission denied reading directory: ${rel}`);
          return;
        }
        throw new ScannerError(`Failed to read directory ${realDir}`, err);
      }

      // Deterministic ordering
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        checkAborted();
        const entryPath = path.join(realDir, entry.name);
        const relativePath = normalizePath(path.relative(resolvedRoot, entryPath));

        let lstat;
        try {
          lstat = await fs.lstat(entryPath);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'EACCES' || code === 'EPERM') {
            skippedFiles.push({
              relativePath,
              reason: 'permission_denied',
              detail: (err as Error).message,
            });
            warnings.push(`Permission denied: ${relativePath}`);
            continue;
          }
          warnings.push(`Cannot stat ${relativePath}: ${(err as Error).message}`);
          continue;
        }

        let isDirectory = lstat.isDirectory();
        let isFile = lstat.isFile();
        let sizeBytes = lstat.size;
        let mtimeMs = lstat.mtimeMs;

        if (lstat.isSymbolicLink()) {
          try {
            const realTarget = await fs.realpath(entryPath);
            if (!isPathInsideRoot(resolvedRoot, realTarget)) {
              skippedFiles.push({
                relativePath,
                reason: 'symlink_escape',
                detail: 'Symlink points outside project root',
              });
              warnings.push(`Skipped symlink escaping root: ${relativePath}`);
              continue;
            }
            const targetStat = await fs.stat(realTarget);
            isDirectory = targetStat.isDirectory();
            isFile = targetStat.isFile();
            sizeBytes = targetStat.size;
            mtimeMs = targetStat.mtimeMs;
          } catch {
            warnings.push(`Skipped broken symlink: ${relativePath}`);
            continue;
          }
        }

        if (isDirectory) {
          if (ignoredDirSet.has(entry.name)) {
            continue;
          }
          await walkDir(entryPath);
          continue;
        }

        if (!isFile || seenRelativePaths.has(relativePath)) {
          continue;
        }
        seenRelativePaths.add(relativePath);

        if (isSensitiveFile(entry.name)) {
          skippedFiles.push({
            relativePath,
            reason: 'sensitive',
            detail: 'Excluded sensitive file',
          });
          continue;
        }

        const lowerName = entry.name.toLowerCase();
        const isConfigFile = KNOWN_CONFIG_FILES.has(lowerName);
        const language = getLanguageForFile(entry.name);

        if (!isConfigFile && (!language || !allowedLanguages.has(language))) {
          continue;
        }

        if (sizeBytes > maxFileSizeBytes) {
          skippedFiles.push({
            relativePath,
            reason: 'too_large',
            detail: `Size ${sizeBytes} exceeds max ${maxFileSizeBytes} bytes`,
          });
          warnings.push(`Skipped large file (${sizeBytes} bytes): ${relativePath}`);
          continue;
        }

        if (!options.verifyContent && !isConfigFile && language && allowedLanguages.has(language)) {
          const known = options.knownFileMetadata?.get(relativePath);
          if (
            known !== undefined &&
            known.mtimeMs !== undefined &&
            known.mtimeMs === mtimeMs &&
            known.sizeBytes === sizeBytes
          ) {
            filesMetadataSkipped += 1;
            files.push({
              absolutePath: entryPath,
              relativePath,
              language,
              sizeBytes,
              mtimeMs,
              content: '',
              contentSkipped: true,
            });
            options.onProgress?.({
              phase: 'discovering',
              current: files.length,
              total: files.length,
              message: `Discovered ${relativePath}`,
            });
            continue;
          }
        }

        let buffer: Buffer;
        try {
          if (sizeBytes > PREFILTER_HEAD_BYTES) {
            const head = await readHeadBytes(entryPath, PREFILTER_HEAD_BYTES);
            if (isBinaryContent(head)) {
              skippedFiles.push({
                relativePath,
                reason: 'binary',
                detail: 'Binary content detected in 64KB prefilter',
              });
              continue;
            }
          }
          buffer = await fs.readFile(entryPath);
          filesRead += 1;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === 'EACCES' || code === 'EPERM') {
            skippedFiles.push({
              relativePath,
              reason: 'permission_denied',
              detail: (err as Error).message,
            });
            warnings.push(`Permission denied reading file: ${relativePath}`);
            continue;
          }
          skippedFiles.push({
            relativePath,
            reason: 'read_error',
            detail: (err as Error).message,
          });
          warnings.push(`Failed to read file ${relativePath}: ${(err as Error).message}`);
          continue;
        }

        if (isBinaryContent(buffer)) {
          skippedFiles.push({
            relativePath,
            reason: 'binary',
            detail: 'Binary content detected',
          });
          continue;
        }

        const content = buffer.toString('utf8');

        if (isConfigFile) {
          configFiles.push({
            name: entry.name,
            relativePath,
            content,
          });
        }

        if (language && allowedLanguages.has(language)) {
          files.push({
            absolutePath: entryPath,
            relativePath,
            language,
            sizeBytes: buffer.byteLength,
            mtimeMs,
            content,
          });

          options.onProgress?.({
            phase: 'discovering',
            current: files.length,
            total: files.length,
            message: `Discovered ${relativePath}`,
          });
        }
      }
    };

    for (const dir of scanDirs) {
      const targetDir = path.resolve(resolvedRoot, dir);
      if (!isPathInsideRoot(resolvedRoot, targetDir)) {
        throw new SecurityError(`Scan directory escapes project root: ${dir}`);
      }
      await walkDir(targetDir);
    }

    files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    configFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

    this.logger.debug('File discovery complete', {
      filesFound: files.length,
      configFilesFound: configFiles.length,
      skippedFiles: skippedFiles.length,
    });

    return {
      projectRoot: resolvedRoot,
      files,
      configFiles,
      skippedFiles,
      warnings,
      stats: {
        filesRead,
        filesMetadataSkipped,
      },
    };
  }
}
