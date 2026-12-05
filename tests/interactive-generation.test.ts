import { execFile } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { analyzeProject, generateMcpProject, planGenerationFromManifest } from '@codeforge/core';
import { buildToolBlueprints } from '@codeforge/mcp-generator';

const execFileAsync = promisify(execFile);
const CLI_ENTRY = path.resolve(process.cwd(), 'apps/cli/dist/index.js');

describe('Milestone 3 — Interactive & Flag-Driven MCP Generation', () => {
  it('supports --auto with non-TTY confirmation guard and --yes generation', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'cf-m3-auto-'));
    try {
      // Non-TTY without --yes must fail cleanly before writing files
      const blockedOut = path.join(tmpOut, 'blocked');
      let failedWithoutYes = false;
      let errOutput = '';
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'generate',
          '--path',
          'examples/typescript-project',
          '--out',
          blockedOut,
          '--auto',
        ]);
      } catch (err) {
        failedWithoutYes = true;
        const e = err as { stdout?: string; stderr?: string; message?: string };
        errOutput = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
      }
      expect(failedWithoutYes).toBe(true);
      expect(errOutput).toContain('--yes');
      await expect(access(blockedOut)).rejects.toThrow();

      // With --yes and -o json, generates ranked tools
      const { stdout } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'generate',
        '--path',
        'examples/typescript-project',
        '--out',
        path.join(tmpOut, 'ok'),
        '--auto',
        '--yes',
        '-o',
        'json',
      ]);
      const result = JSON.parse(stdout) as {
        approvedToolsCount: number;
        registeredToolNames: string[];
      };
      expect(result.approvedToolsCount).toBeGreaterThan(0);
      expect(result.registeredToolNames.length).toBeGreaterThan(0);
    } finally {
      await rm(tmpOut, { recursive: true, force: true });
    }
  });

  it('supports --endpoints selection and rejects invalid endpoint identifiers', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'cf-m3-ep-'));
    try {
      const analysis = await analyzeProject({
        projectRoot: 'examples/typescript-project',
        ai: false,
        saveManifest: false,
      });

      expect(() =>
        planGenerationFromManifest(analysis.manifest, {
          mode: 'endpoints',
          endpointSelectors: ['GET /nonexistent-endpoint-xyz'],
        }),
      ).toThrow(/Invalid endpoint identifier/i);

      const allEpPlan = planGenerationFromManifest(analysis.manifest, {
        mode: 'all-endpoints',
      });
      expect(allEpPlan.selected.length).toBeGreaterThan(0);

      const firstEp = allEpPlan.selected[0]!;
      const { stdout } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'generate',
        '--path',
        'examples/typescript-project',
        '--out',
        path.join(tmpOut, 'selected'),
        '--endpoints',
        firstEp.endpointLabel!,
        '-o',
        'json',
      ]);
      const result = JSON.parse(stdout) as {
        approvedToolsCount: number;
        registeredToolNames: string[];
      };
      expect(result.approvedToolsCount).toBe(1);
      expect(result.registeredToolNames).toEqual([firstEp.toolName]);
    } finally {
      await rm(tmpOut, { recursive: true, force: true });
    }
  });

  it('supports --all-endpoints and --custom --query without inventing unverified tools', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'cf-m3-custom-'));
    try {
      const { stdout: allEpStdout } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'generate',
        '--path',
        'examples/typescript-project',
        '--out',
        path.join(tmpOut, 'all-ep'),
        '--all-endpoints',
        '-o',
        'json',
      ]);
      const allEpResult = JSON.parse(allEpStdout) as {
        approvedToolsCount: number;
        registeredToolNames: string[];
      };
      expect(allEpResult.approvedToolsCount).toBeGreaterThan(1);

      const { stdout } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'generate',
        '--path',
        'examples/typescript-project',
        '--out',
        path.join(tmpOut, 'custom-ok'),
        '--custom',
        '--query',
        'Get user by id',
        '--yes',
        '-o',
        'json',
      ]);
      const result = JSON.parse(stdout) as {
        approvedToolsCount: number;
        registeredToolNames: string[];
      };
      expect(result.approvedToolsCount).toBeGreaterThan(0);
      expect(result.approvedToolsCount).toBeLessThanOrEqual(allEpResult.approvedToolsCount);
      expect(result.registeredToolNames.some((n) => n.includes('user'))).toBe(true);

      // Query for capability that does not exist must fail clearly without inventing tools
      let failedNotFound = false;
      let errMsg = '';
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'generate',
          '--path',
          'examples/typescript-project',
          '--out',
          path.join(tmpOut, 'custom-missing'),
          '--custom',
          '--query',
          'Process bitcoin cryptocurrency invoices',
          '--yes',
        ]);
      } catch (err) {
        failedNotFound = true;
        const e = err as { stdout?: string; stderr?: string; message?: string };
        errMsg = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
      }
      expect(failedNotFound).toBe(true);
      expect(errMsg).toMatch(/No discovered functions or endpoints matched query/i);
    } finally {
      await rm(tmpOut, { recursive: true, force: true });
    }
  });

  it('handles empty discovery results and preserves remote upload consent protections', async () => {
    const tmpEmpty = await mkdtemp(path.join(os.tmpdir(), 'cf-m3-empty-'));
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'cf-m3-out-'));
    try {
      const emptyAnalysis = await analyzeProject({
        projectRoot: tmpEmpty,
        ai: false,
        saveManifest: false,
      });
      expect(() =>
        planGenerationFromManifest(emptyAnalysis.manifest, { mode: 'auto' }),
      ).toThrow(/No eligible functions or endpoints/i);

      await expect(
        generateMcpProject({
          projectRoot: 'examples/typescript-project',
          outputDir: path.join(tmpOut, 'blocked-remote'),
          ai: true,
          provider: 'bedrock',
          allowNetworkUpload: false,
        }),
      ).rejects.toThrow(/--allow-network-upload/);

      await expect(
        generateMcpProject({
          projectRoot: 'examples/typescript-project',
          outputDir: path.join(tmpOut, 'blocked-vertex'),
          ai: true,
          provider: 'vertex',
          allowNetworkUpload: false,
        }),
      ).rejects.toThrow(/--allow-network-upload/);
    } finally {
      await rm(tmpEmpty, { recursive: true, force: true });
      await rm(tmpOut, { recursive: true, force: true });
    }
  });

  it('prevents includeFunctionIds from bypassing evaluateToolApproval() on critical/high-risk candidates', async () => {
    const analysis = await analyzeProject({
      projectRoot: 'examples/typescript-project',
      ai: false,
      saveManifest: false,
    });

    const criticalOrHigh = (analysis.manifest.intelligence?.toolCandidates ?? []).filter(
      (c) => c.riskLevel === 'critical' || c.riskLevel === 'high',
    );
    const ids = criticalOrHigh.map((c) => c.functionId);
    if (ids.length > 0) {
      const res = buildToolBlueprints(analysis.manifest, {
        allowHighRisk: false,
        includeRejected: false,
        includeFunctionIds: ids,
      });
      expect(res.approvedCount).toBe(0);
      expect(res.blueprints).toHaveLength(0);
    }

    // Unknown/non-existent function IDs produce zero blueprints without inventing tools
    const unknownRes = buildToolBlueprints(analysis.manifest, {
      includeFunctionIds: ['nonexistent-fn-id-xyz'],
    });
    expect(unknownRes.blueprints).toHaveLength(0);
  });
});
