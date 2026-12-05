import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { generateMcpProject } from '@codeforge/core';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

async function runCli(args: string[]) {
  return execFileAsync(process.execPath, [CLI_BIN, ...args], {
    env: {
      ...process.env,
      NO_COLOR: '1',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
    },
  });
}

async function compileAndInitializeGeneratedServer(outputDir: string): Promise<void> {
  const nmDir = path.join(outputDir, 'node_modules');
  await fs.mkdir(nmDir, { recursive: true });
  await fs.symlink(
    path.resolve('packages/mcp-generator/node_modules/@modelcontextprotocol'),
    path.join(nmDir, '@modelcontextprotocol'),
    'junction',
  );
  await fs.symlink(
    path.resolve('packages/mcp-generator/node_modules/ajv'),
    path.join(nmDir, 'ajv'),
    'junction',
  );
  await fs.symlink(
    path.resolve('node_modules/@types'),
    path.join(nmDir, '@types'),
    'junction',
  );

  const tscBin = path.resolve('node_modules/typescript/bin/tsc');
  await execFileAsync(process.execPath, [tscBin, '-p', path.join(outputDir, 'tsconfig.json')]);

  const serverMod = (await import(
    pathToFileURL(path.join(outputDir, 'dist/server.js')).href
  )) as {
    createCodeForgeMcpServer: () => unknown;
  };
  expect(serverMod.createCodeForgeMcpServer()).toBeDefined();
}

describe('Phase 4 – Milestone 4: CLI Generate & End-to-End Integration', () => {
  it('displays generate help text', async () => {
    const mainHelp = await runCli(['--help']);
    expect(mainHelp.stdout).toContain('generate');

    const genHelp = await runCli(['generate', '--help']);
    expect(genHelp.stdout).toContain('--out');
    expect(genHelp.stdout).toContain('--include-high-risk');
    expect(genHelp.stdout).toContain('--force');
  });

  it('generates, compiles, and initializes MCP server from examples/typescript-project via CLI', async () => {
    const outRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codeforge-p4m4-ts-'));
    const outDir = path.join(outRoot, 'mcp-server');
    try {
      const { stdout } = await runCli([
        'generate',
        '--path',
        'examples/typescript-project',
        '--out',
        outDir,
        '--ai',
        '--provider',
        'mock',
        '--output',
        'json',
      ]);

      const report = JSON.parse(stdout) as {
        registeredToolNames: string[];
        rejectedToolsCount: number;
      };
      expect(report.registeredToolNames).toEqual([
        'users_controller_create_user',
        'users_controller_list_users',
      ]);
      expect(report.rejectedToolsCount).toBeGreaterThanOrEqual(1);
      expect(report.registeredToolNames).not.toContain('format_currency');

      await compileAndInitializeGeneratedServer(outDir);
    } finally {
      await fs.rm(outRoot, { recursive: true, force: true });
    }
  });

  it('generates, compiles, and initializes MCP server from examples/python-project with deterministic fallback', async () => {
    const outRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codeforge-p4m4-py-'));
    const outDir = path.join(outRoot, 'mcp-server');
    try {
      const { stdout } = await runCli([
        'generate',
        '--path',
        'examples/python-project',
        '--out',
        outDir,
        '--output',
        'json',
      ]);

      const report = JSON.parse(stdout) as {
        languages: string[];
        frameworks: string[];
        registeredToolNames: string[];
      };
      expect(report.languages).toEqual(['python']);
      expect(report.frameworks).toContain('FastAPI');
      expect(report.registeredToolNames).toEqual(['get_order', 'health_check']);

      await compileAndInitializeGeneratedServer(outDir);
    } finally {
      await fs.rm(outRoot, { recursive: true, force: true });
    }
  });

  it('enforces overwrite protection, path safety, risk gating, and no-partial-output on failures', async () => {
    const srcTmp = await createTempProject('codeforge-p4m4-sec-src-');
    const outRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'codeforge-p4m4-sec-out-'));
    const outDir = path.join(outRoot, 'server');
    try {
      await srcTmp.writeFile(
        'package.json',
        JSON.stringify({ name: 'sec-test', dependencies: { express: '^4.21.0' } }),
      );
      const originalSource = `import express from 'express';
const app = express();
const prisma = { item: { create: async (d: unknown) => d } };

/**
 * Sync item with external API and DB.
 */
export async function syncItem(id: string): Promise<unknown> {
  await fetch('https://api.example.com/sync');
  return prisma.item.create(id);
}
app.post('/sync', syncItem);

export function dangerousEval(cmd: string): void {
  eval(cmd);
}
`;
      const srcFile = await srcTmp.writeFile('src/app.ts', originalSource);

      // 1. Default run excludes high-risk and critical-risk
      const r1 = await generateMcpProject({
        projectRoot: srcTmp.rootDir,
        outputDir: outDir,
      });
      expect(r1.registeredToolNames).toEqual([]);
      expect(r1.highRiskExcludedCount).toBe(1);

      // 2. Existing output not overwritten without --force
      await expect(
        generateMcpProject({
          projectRoot: srcTmp.rootDir,
          outputDir: outDir,
          force: false,
        }),
      ).rejects.toThrow(/already exists/i);

      // 3. With --force and --include-high-risk: high-risk included, critical still excluded
      const r2 = await generateMcpProject({
        projectRoot: srcTmp.rootDir,
        outputDir: outDir,
        includeHighRisk: true,
        force: true,
      });
      expect(r2.registeredToolNames).toEqual(['sync_item']);
      expect(r2.registeredToolNames).not.toContain('dangerous_eval');

      // 4. Rejects outputDir === sourceRoot
      await expect(
        generateMcpProject({
          projectRoot: srcTmp.rootDir,
          outputDir: srcTmp.rootDir,
          force: true,
        }),
      ).rejects.toThrow(/must not overwrite/i);

      // 5. Failed generation (missing network consent) does not leave partial output
      const failedOut = path.join(outRoot, 'should-not-exist');
      await expect(
        generateMcpProject({
          projectRoot: srcTmp.rootDir,
          outputDir: failedOut,
          ai: true,
          provider: 'openai',
          allowNetworkUpload: false,
        }),
      ).rejects.toThrow(/blocked by security policy/i);
      await expect(fs.stat(failedOut)).rejects.toThrow();

      // 6. Source project remains completely unchanged
      const afterSource = await fs.readFile(srcFile, 'utf8');
      expect(afterSource).toBe(originalSource);
    } finally {
      await srcTmp.cleanup();
      await fs.rm(outRoot, { recursive: true, force: true });
    }
  });
});
