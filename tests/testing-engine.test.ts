import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  TestOrchestrator,
  TestRegistry,
  resolveTestEngineConfig,
} from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

describe('Phase 5 – Milestone 1: Testing Framework & Execution Architecture', () => {
  it('registers tests, rejects duplicates, and filters by category and enabled status', () => {
    const registry = new TestRegistry();
    registry.register({
      id: 't_b',
      name: 'Schema check B',
      category: 'schema',
      handler: () => ({ status: 'passed', message: 'ok' }),
    });
    registry.register({
      id: 't_a',
      name: 'Security check A',
      category: 'security',
      handler: () => ({ status: 'passed', message: 'ok' }),
    });
    registry.register({
      id: 't_disabled',
      name: 'Disabled test',
      category: 'schema',
      enabled: false,
      handler: () => ({ status: 'passed', message: 'ok' }),
    });

    expect(() =>
      registry.register({
        id: 't_a',
        name: 'Duplicate',
        category: 'security',
        handler: () => ({ status: 'passed', message: 'ok' }),
      }),
    ).toThrow(/Duplicate test ID/);

    const allEnabled = registry.list();
    expect(allEnabled.map((t) => t.id)).toEqual(['t_a', 't_b']);

    const schemaOnly = registry.list({ categories: ['schema'] });
    expect(schemaOnly.map((t) => t.id)).toEqual(['t_b']);
  });

  it('executes tests with concurrency limits, failure isolation, deterministic ordering, and secret redaction', async () => {
    const registry = new TestRegistry();
    let active = 0;
    let maxActive = 0;

    for (const id of ['z_pass', 'a_fail', 'm_throw', 'b_pass']) {
      registry.register({
        id,
        name: `Test ${id}`,
        category: id.startsWith('a') ? 'security' : 'runtime',
        severity: id === 'a_fail' ? 'high' : 'low',
        handler: async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 15));
          active -= 1;

          if (id === 'a_fail') {
            return {
              status: 'failed',
              message: 'Failed with token sk-secret-123456789012',
              errorDetails: 'Header Bearer eyJhbGciOiJIUzI1NiJ9 failed',
            };
          }
          if (id === 'm_throw') {
            throw new Error('Crash with key sk-ant-secret999999999999');
          }
          return { status: 'passed', message: 'Passed cleanly' };
        },
      });
    }

    const orchestrator = new TestOrchestrator();
    const report = await orchestrator.execute({
      registry,
      config: { maxConcurrency: 2, defaultTimeoutMs: 1000 },
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(report.results.map((r) => r.id)).toEqual(['a_fail', 'b_pass', 'm_throw', 'z_pass']);
    expect(report.summary).toMatchObject({
      total: 4,
      passed: 2,
      failed: 1,
      skipped: 0,
      errors: 1,
      passPercentage: 50,
      overallStatus: 'error',
    });

    const failRes = report.results.find((r) => r.id === 'a_fail')!;
    expect(failRes.message).not.toContain('sk-secret-123456789012');
    expect(failRes.message).toContain('[REDACTED]');
    expect(failRes.errorDetails).toContain('[REDACTED]');

    const errRes = report.results.find((r) => r.id === 'm_throw')!;
    expect(errRes.status).toBe('error');
    expect(errRes.message).not.toContain('sk-ant-secret999999999999');
    expect(errRes.message).toContain('[REDACTED]');
  });

  it('enforces per-test timeouts and AbortSignal cancellation', async () => {
    const registry = new TestRegistry();
    registry.register({
      id: 't_timeout',
      name: 'Slow test',
      category: 'runtime',
      handler: async () => {
        await new Promise((r) => setTimeout(r, 200));
        return { status: 'passed', message: 'late' };
      },
    });

    const orchestrator = new TestOrchestrator();
    const timeoutReport = await orchestrator.execute({
      registry,
      config: {
        defaultTimeoutMs: 1000,
        perTestTimeouts: { t_timeout: 25 },
      },
    });
    expect(timeoutReport.results[0]?.status).toBe('error');
    expect(timeoutReport.results[0]?.message).toContain('timed out');

    const controller = new AbortController();
    controller.abort();
    const cancelledReport = await orchestrator.execute({
      registry,
      config: { signal: controller.signal },
    });
    expect(cancelledReport.results[0]?.status).toBe('skipped');
    expect(cancelledReport.summary.skipped).toBe(1);
  });

  it('rejects invalid configuration and supports codeforge test --help', async () => {
    expect(() => resolveTestEngineConfig({ maxConcurrency: 0 })).toThrow();
    expect(() => resolveTestEngineConfig({ defaultTimeoutMs: -5 })).toThrow();

    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, 'test', '--help'], {
      env: { ...process.env, NO_COLOR: '1' },
    });
    expect(stdout).toContain('test');
    expect(stdout).toContain('--generated');
    expect(stdout).toContain('--fail-on');
  });
});
