import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const CLI_DIST = path.resolve(process.cwd(), 'apps/cli/dist/index.js');

describe('E1 — Lazy CLI Command Loading', () => {
  it('prints --version and --help with all registered commands and exit code 0', async () => {
    const versionRes = await execFileAsync(process.execPath, [CLI_DIST, '--version']);
    expect(versionRes.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

    const helpRes = await execFileAsync(process.execPath, [CLI_DIST, '--help']);
    for (const cmd of [
      'init',
      'scan',
      'info',
      'analyze',
      'generate',
      'test',
      'serve',
      'runtime',
      'model',
      'config',
      'update',
      'uninstall',
      'build',
      'logs',
    ]) {
      expect(helpRes.stdout).toContain(cmd);
    }
  });

  it('prints subcommand --help for lazy-loaded commands', async () => {
    for (const cmd of ['scan', 'generate', 'build', 'logs', 'model']) {
      const res = await execFileAsync(process.execPath, [CLI_DIST, cmd, '--help']);
      expect(res.stdout).toContain(`Usage: codeforge ${cmd}`);
    }
  });

  it('does not statically import heavy core, ai-engine, scanner, runtime, or parser modules in CLI entry chunk', async () => {
    const entryBundle = await readFile(CLI_DIST, 'utf8');
    // Static top-level imports in dist/index.js should only reference commander, node builtins, and lazy chunks
    const staticImportLines = entryBundle
      .split(/\r?\n/)
      .filter((line) => line.startsWith('import '));

    const forbiddenStatic = [
      '@codeforge/core',
      '@codeforge/ai-engine',
      '@codeforge/scanner',
      '@codeforge/runtime',
      '@codeforge/hosting',
      '@codeforge/mcp-generator',
      '@codeforge/parser-',
    ];
    for (const line of staticImportLines) {
      for (const pkg of forbiddenStatic) {
        expect(line).not.toContain(pkg);
      }
    }
  });

  it('executes a real offline scan command cleanly via lazy loading', async () => {
    const res = await execFileAsync(process.execPath, [
      CLI_DIST,
      'scan',
      '--path',
      'examples/typescript-project',
      '-o',
      'json',
    ]);
    const manifest = JSON.parse(res.stdout) as { files: unknown[] };
    expect(Array.isArray(manifest.files)).toBe(true);
    expect(manifest.files.length).toBeGreaterThan(0);
  });

  it('returns exit code 1 for unknown command without crashing', async () => {
    let failed = false;
    try {
      await execFileAsync(process.execPath, [CLI_DIST, 'nonexistent-subcommand']);
    } catch (err) {
      failed = true;
      expect((err as { code?: number }).code).toBe(1);
    }
    expect(failed).toBe(true);
  });
});
