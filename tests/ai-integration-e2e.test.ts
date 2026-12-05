import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { readManifest, validateManifest } from '@codeforge/manifest';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

async function runCli(args: string[], envOverrides: Record<string, string> = {}) {
  return execFileAsync(process.execPath, [CLI_BIN, ...args], {
    env: {
      ...process.env,
      NO_COLOR: '1',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      ...envOverrides,
    },
  });
}

describe('Phase 3 – Milestone 5: End-to-End CLI Analyze & Manifest Integration', () => {
  it('displays analyze help text and includes analyze in main help', async () => {
    const mainHelp = await runCli(['--help']);
    expect(mainHelp.stdout).toContain('analyze');

    const analyzeHelp = await runCli(['analyze', '--help']);
    expect(analyzeHelp.stdout).toContain('--ai');
    expect(analyzeHelp.stdout).toContain('--provider');
    expect(analyzeHelp.stdout).toContain('--allow-network-upload');
  });

  it('analyzes TypeScript and Python projects offline with mock provider, persists aiAnalysis, and uses cache', async () => {
    const tmp = await createTempProject('codeforge-m5-e2e-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({ name: 'm5-e2e', dependencies: { express: '^4.21.0' } }),
      );
      await tmp.writeFile(
        'src/service.ts',
        `/**
 * Calculate order total with tax.
 */
export function calculateTotal(subtotal: number, taxRate: number | null = null): number {
  return subtotal * (1 + (taxRate ?? 0));
}

export function unsafeEval(code: string): void {
  eval(code);
}
`,
      );
      await tmp.writeFile(
        'app/helper.py',
        `def format_greeting(name: str, formal: bool = False) -> str:
    """Format a user greeting."""
    return f"Hello, {name}" if not formal else f"Greetings, {name}"
`,
      );

      // 1. First run with --ai --provider mock
      const res1 = await runCli([
        'analyze',
        '--path',
        tmp.rootDir,
        '--ai',
        '--provider',
        'mock',
        '--output',
        'json',
      ]);
      const manifest1 = validateManifest(JSON.parse(res1.stdout));
      expect(manifest1.aiAnalysis).toBeDefined();
      expect(manifest1.aiAnalysis?.version).toBe('3.0');
      expect(manifest1.aiAnalysis?.provider).toBe('mock');
      expect(manifest1.aiAnalysis?.tools.length).toBeGreaterThanOrEqual(2);
      expect(
        manifest1.aiAnalysis?.tools.some((t) => t.toolName === 'unsafe_eval'),
      ).toBe(false);

      // Verify Draft 2020-12 nullable type array on taxRate
      const calcTool = manifest1.aiAnalysis?.tools.find(
        (t) => t.toolName === 'calculate_total',
      );
      expect(calcTool).toBeDefined();
      expect(
        (calcTool?.inputSchema as { properties?: Record<string, { type?: unknown }> })?.properties
          ?.taxRate?.type,
      ).toEqual(['number', 'null']);

      // Verify manifest persisted and reloadable
      const reloaded = await readManifest(tmp.rootDir);
      expect(reloaded?.aiAnalysis?.tools.length).toBe(manifest1.aiAnalysis?.tools.length);

      // 2. Second run uses cache
      const res2 = await runCli([
        'analyze',
        '--path',
        tmp.rootDir,
        '--ai',
        '--provider',
        'mock',
        '--output',
        'json',
      ]);
      const manifest2 = validateManifest(JSON.parse(res2.stdout));
      expect(manifest2.aiAnalysis?.stats.cachedCount).toBeGreaterThanOrEqual(2);
    } finally {
      await tmp.cleanup();
    }
  });

  it('enforces network-upload consent and reports missing API key cleanly without network calls', async () => {
    const tmp = await createTempProject('codeforge-m5-sec-');
    try {
      await tmp.writeFile('src/app.ts', 'export function ok(x: string): string { return x; }\n');

      // Blocked without --allow-network-upload
      await expect(
        runCli(['analyze', '--path', tmp.rootDir, '--ai', '--provider', 'openai']),
      ).rejects.toThrow();

      // With --allow-network-upload but missing OPENAI_API_KEY -> fails cleanly before network call
      await expect(
        runCli([
          'analyze',
          '--path',
          tmp.rootDir,
          '--ai',
          '--provider',
          'openai',
          '--allow-network-upload',
        ]),
      ).rejects.toThrow();

      // Invalid provider -> non-zero exit code
      await expect(
        runCli(['analyze', '--path', tmp.rootDir, '--ai', '--provider', 'invalid-provider']),
      ).rejects.toThrow();
    } finally {
      await tmp.cleanup();
    }
  });
});
