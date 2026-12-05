import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { validateManifest } from '@codeforge/manifest';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

async function runCli(args: string[]) {
  return execFileAsync(process.execPath, [CLI_BIN, ...args], {
    env: { ...process.env, NO_COLOR: '1' },
  });
}

describe('CodeForge CLI End-to-End', () => {
  it('prints help text', async () => {
    const { stdout } = await runCli(['--help']);
    expect(stdout).toContain('codeforge');
    expect(stdout).toContain('init');
    expect(stdout).toContain('scan');
    expect(stdout).toContain('info');
  });

  it('initializes, scans mixed TypeScript + Python project, validates manifest, and shows info', async () => {
    const tmp = await createTempProject('codeforge-e2e-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({ name: 'mixed-app', dependencies: { express: '^4.21.0' } }),
      );
      await tmp.writeFile('requirements.txt', 'fastapi==0.115.0\n');
      await tmp.writeFile(
        'src/server.ts',
        `import express from 'express';
const app = express();
/**
 * Health check endpoint handler.
 */
export function getHealth(): string { return 'ok'; }
app.get('/health', getHealth);
`,
      );
      await tmp.writeFile(
        'api/main.py',
        `from fastapi import FastAPI
app = FastAPI()
@app.get("/items/{item_id}")
async def get_item(item_id: str) -> dict:
    """Get an item by ID."""
    return {"id": item_id}
`,
      );

      // 1. codeforge init
      const initRes = await runCli(['init', '--path', tmp.rootDir]);
      expect(initRes.stdout).toContain('Initialized CodeForge for "mixed-app"');

      const configRaw = await fs.readFile(path.join(tmp.rootDir, '.codeforge/config.json'), 'utf8');
      expect(JSON.parse(configRaw)).toMatchObject({ projectName: 'mixed-app' });

      // 2. codeforge scan --output json
      const scanRes = await runCli(['scan', '--path', tmp.rootDir, '--output', 'json']);
      const manifest = validateManifest(JSON.parse(scanRes.stdout));

      expect(manifest.project.name).toBe('mixed-app');
      expect(manifest.project.languages).toEqual(['python', 'typescript']);
      expect(manifest.project.frameworks.map((f) => f.id)).toContain('express');
      expect(manifest.project.frameworks.map((f) => f.id)).toContain('fastapi');
      expect(manifest.statistics.filesScanned).toBe(2);
      expect(manifest.statistics.endpointsFound).toBe(2);
      expect(manifest.statistics.mcpCandidatesFound).toBeGreaterThanOrEqual(2);

      // 3. codeforge scan --language python
      const pyOnlyRes = await runCli([
        'scan',
        '--path',
        tmp.rootDir,
        '--language',
        'python',
        '--output',
        'json',
      ]);
      const pyManifest = validateManifest(JSON.parse(pyOnlyRes.stdout));
      expect(pyManifest.project.languages).toEqual(['python']);
      expect(pyManifest.statistics.filesScanned).toBe(1);

      // 4. codeforge info
      const infoRes = await runCli(['info', '--path', tmp.rootDir]);
      expect(infoRes.stdout).toContain('mixed-app');
      expect(infoRes.stdout).toContain('python');
      expect(infoRes.stdout).toContain('Last scan:       success');
    } finally {
      await tmp.cleanup();
    }
  });

  it('returns non-zero exit code on invalid CLI arguments or non-existent path', async () => {
    await expect(runCli(['init', '--path', './definitely-does-not-exist-xyz'])).rejects.toThrow();
    await expect(
      runCli(['scan', '--path', 'examples/typescript-project', '--output', 'xml']),
    ).rejects.toThrow();
    await expect(
      runCli(['scan', '--path', 'examples/typescript-project', '--language', 'cobol']),
    ).rejects.toThrow();
  });
});
