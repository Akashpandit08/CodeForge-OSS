import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { generateMcpProject } from '@codeforge/core';
import {
  E2ETestOrchestrator,
  createTempProject,
  formatE2EReportText,
} from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

describe('Phase 5 – Milestone 4: End-to-End Testing Engine', () => {
  it('runs full offline E2E pipeline on TypeScript HTTP + direct function fixture with source immutability', async () => {
    const fixture = await createTempProject('cf-e2e-ts-');
    try {
      await fixture.writeFile(
        'package.json',
        JSON.stringify({
          name: 'ts-e2e-fixture',
          dependencies: { express: '^4.19.0' },
        }),
      );
      await fixture.writeFile(
        'src/routes.ts',
        `import express from 'express';
const app = express();

export function getOrder(orderId: string): { id: string } {
  return { id: orderId };
}

app.get('/orders/:orderId', (req, res) => {
  res.json(getOrder(req.params.orderId));
});

export function calculateSubtotal(price: number, qty: number): number {
  return price * qty;
}

export function deleteDatabaseRecords(tableName: string): void {
  // critical/destructive naming triggers risk & approval gates
  void tableName;
}
`,
      );

      const orchestrator = new E2ETestOrchestrator();
      const report = await orchestrator.run({
        projectPath: fixture.rootDir,
        useMockAi: true,
        concurrency: 2,
        timeoutMs: 5000,
      });

      expect(report.mode).toBe('source_project');
      expect(report.summary.failed).toBe(0);
      expect(report.summary.errors).toBe(0);
      expect(report.summary.overallStatus).toBe('passed');
      expect(report.generatedProjectValidation.valid).toBe(true);
      expect(report.byCategory.end_to_end?.passed).toBeGreaterThanOrEqual(1);
      expect(report.byCategory.security?.passed).toBeGreaterThanOrEqual(3);
      expect(report.tools.length).toBeGreaterThanOrEqual(1);

      // Rejected/critical tools must never be registered
      for (const t of report.tools) {
        if (t.approvalStatus === 'rejected' || t.riskLevel === 'critical') {
          expect(t.registeredInGeneratedServer).toBe(false);
        }
      }

      const textSummary = formatE2EReportText(report);
      expect(textSummary).toContain('CodeForge Test Report (source_project)');
    } finally {
      await fixture.cleanup();
    }
  });

  it('runs full offline E2E pipeline on Python fixture project', async () => {
    const fixture = await createTempProject('cf-e2e-py-');
    try {
      await fixture.writeFile('requirements.txt', 'fastapi==0.115.0\n');
      await fixture.writeFile(
        'app.py',
        `from fastapi import FastAPI
app = FastAPI()

def compute_tax(amount: float, rate: float) -> float:
    return amount * rate

@app.get("/health")
def health_check() -> dict:
    return {"status": "ok"}
`,
      );

      const orchestrator = new E2ETestOrchestrator();
      const report = await orchestrator.run({
        projectPath: fixture.rootDir,
        useMockAi: true,
      });

      expect(report.summary.failed).toBe(0);
      expect(report.summary.errors).toBe(0);
      expect(report.summary.overallStatus).toBe('passed');
      expect(report.generatedProjectValidation.valid).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });

  it('handles empty source files, missing schema evidence, and malformed/non-existent paths cleanly', async () => {
    const emptyFixture = await createTempProject('cf-e2e-empty-');
    try {
      await emptyFixture.writeFile('src/empty.ts', '');
      const orchestrator = new E2ETestOrchestrator();
      const emptyReport = await orchestrator.run({
        projectPath: emptyFixture.rootDir,
        useMockAi: true,
      });

      expect(emptyReport.summary.failed).toBe(0);
      expect(emptyReport.summary.errors).toBe(0);
      expect(emptyReport.summary.skipped).toBeGreaterThanOrEqual(1);
      expect(emptyReport.generatedProjectValidation.valid).toBe(true);

      await expect(
        orchestrator.run({
          projectPath: path.join(emptyFixture.rootDir, 'does-not-exist'),
        }),
      ).rejects.toThrow();
    } finally {
      await emptyFixture.cleanup();
    }
  });

  it('supports AbortSignal cancellation and validates existing generated MCP directories via CLI', async () => {
    const fixture = await createTempProject('cf-e2e-cli-');
    const outParent = await createTempProject('cf-e2e-cli-out-');
    try {
      await fixture.writeFile(
        'package.json',
        JSON.stringify({ name: 'cli-e2e-fixture', dependencies: { express: '^4.19.0' } }),
      );
      await fixture.writeFile(
        'src/server.ts',
        `import express from 'express';
const app = express();
app.get('/ping', (_req, res) => res.json({ pong: true }));
`,
      );

      // 1. Pre-cancelled AbortSignal aborts cleanly
      const controller = new AbortController();
      controller.abort();
      const orchestrator = new E2ETestOrchestrator();
      await expect(
        orchestrator.run({
          projectPath: fixture.rootDir,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/cancelled/i);

      // 2. CLI `codeforge test --path ... --output json`
      const { stdout: cliSourceJson } = await execFileAsync(
        'node',
        [CLI_BIN, 'test', '--path', fixture.rootDir, '--output', 'json', '--concurrency', '2'],
      );
      const parsedSource = JSON.parse(cliSourceJson) as {
        mode: string;
        summary: { overallStatus: string; failed: number };
      };
      expect(parsedSource.mode).toBe('source_project');
      expect(parsedSource.summary.overallStatus).toBe('passed');
      expect(parsedSource.summary.failed).toBe(0);

      // 3. CLI `codeforge test --generated <dir> --output json`
      const generatedDir = path.join(outParent.rootDir, 'mcp-out');
      await generateMcpProject({
        projectRoot: fixture.rootDir,
        outputDir: generatedDir,
        force: true,
      });
      const { stdout: cliGenJson } = await execFileAsync(
        'node',
        [CLI_BIN, 'test', '--generated', generatedDir, '--output', 'json'],
      );
      const parsedGen = JSON.parse(cliGenJson) as {
        mode: string;
        generatedProjectValidation: { valid: boolean };
      };
      expect(parsedGen.mode).toBe('generated_project');
      expect(parsedGen.generatedProjectValidation.valid).toBe(true);
    } finally {
      await fixture.cleanup();
      await outParent.cleanup();
    }
  });
});
