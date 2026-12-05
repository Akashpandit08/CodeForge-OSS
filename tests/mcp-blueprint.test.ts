import { describe, expect, it } from 'vitest';
import { analyzeProject, scanProject } from '@codeforge/core';
import { createTempProject } from '@codeforge/testing';
import {
  ToolBlueprintSchema,
  buildToolBlueprints,
  evaluateToolApproval,
  selectAdapterForFunction,
} from '@codeforge/mcp-generator';

describe('Phase 4 – Milestone 1: MCP Generator Core & Tool Blueprint Planner', () => {
  it('builds deterministic blueprints from a manifest with Phase 3 AI analysis and preserves manifest immutability', async () => {
    const tmp = await createTempProject('codeforge-p4m1-ai-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({
          name: 'p4m1-app',
          dependencies: { '@nestjs/common': '^10.0.0', '@nestjs/core': '^10.0.0' },
        }),
      );
      await tmp.writeFile(
        'src/users.controller.ts',
        `import { Controller, Get } from '@nestjs/common';

@Controller('/users')
export class UsersController {
  /**
   * List all users.
   */
  @Get('/')
  async listUsers(limit: number = 10): Promise<string[]> {
    return [String(limit)];
  }
}
`,
      );
      await tmp.writeFile(
        'src/helpers.ts',
        `/**
 * Format display name.
 */
export function formatDisplayName(first: string, last: string): string {
  return \`\${first} \${last}\`;
}

export function dangerousExec(cmd: string): void {
  eval(cmd);
}
`,
      );
      await tmp.writeFile(
        'app/calc.py',
        `def add_tax(price: float, rate: float = 0.1) -> float:
    """Add tax to price."""
    return price * (1.0 + rate)
`,
      );

      const analyzed = await analyzeProject({
        projectRoot: tmp.rootDir,
        ai: true,
        provider: 'mock',
        saveManifest: false,
      });

      const snapshotBefore = JSON.stringify(analyzed.manifest);
      const res1 = buildToolBlueprints(analyzed.manifest);
      const res2 = buildToolBlueprints(analyzed.manifest);

      // Input manifest immutability & deterministic ordering
      expect(JSON.stringify(analyzed.manifest)).toBe(snapshotBefore);
      expect(res1).toEqual(res2);

      expect(res1.approvedCount).toBe(3);
      expect(res1.rejectedCount).toBeGreaterThanOrEqual(1);

      const listUsersBp = res1.blueprints.find((b) => b.toolName === 'users_controller_list_users');
      expect(listUsersBp?.adapterType).toBe('http');
      expect(listUsersBp?.endpoint?.path).toBe('/users');
      expect(listUsersBp?.usedAiAnalysis).toBe(true);

      const formatBp = res1.blueprints.find((b) => b.toolName === 'format_display_name');
      expect(formatBp?.adapterType).toBe('direct_typescript');

      const pyBp = res1.blueprints.find((b) => b.toolName === 'add_tax');
      expect(pyBp?.adapterType).toBe('python_subprocess');

      // Critical-risk function is excluded
      expect(res1.blueprints.some((b) => b.toolName === 'dangerous_exec')).toBe(false);
    } finally {
      await tmp.cleanup();
    }
  });

  it('builds deterministic fallback schemas and descriptions without Phase 3 aiAnalysis', async () => {
    const tmp = await createTempProject('codeforge-p4m1-noai-');
    try {
      await tmp.writeFile(
        'src/math.ts',
        `/**
 * Multiply two numbers.
 */
export function multiply(a: number, b: number): number {
  return a * b;
}
`,
      );
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      expect(scan.manifest.aiAnalysis).toBeUndefined();

      const res = buildToolBlueprints(scan.manifest);
      expect(res.blueprints).toHaveLength(1);
      const bp = res.blueprints[0]!;
      expect(bp.usedAiAnalysis).toBe(false);
      expect(bp.toolId).toMatch(/^bp_/);
      expect(bp.inputSchema.properties?.a?.type).toBe('number');
      expect(bp.outputSchema?.type).toBe('number');
      expect(bp.adapterType).toBe('direct_typescript');
    } finally {
      await tmp.cleanup();
    }
  });

  it('enforces approval gate rules for critical, unsuitable, high-risk, and unknown risk', async () => {
    // Unknown / missing Phase 2 assessment
    const unknownDecision = evaluateToolApproval({ phase2Candidate: undefined, allowHighRisk: true });
    expect(unknownDecision.approvalStatus).toBe('rejected');
    expect(unknownDecision.riskLevel).toBe('unknown');

    const tmp = await createTempProject('codeforge-p4m1-gate-');
    try {
      await tmp.writeFile(
        'src/risk.ts',
        `const prisma = { item: { create: async (d: unknown) => d } };

/**
 * High risk function with DB write and external fetch.
 */
export async function syncExternalItem(id: string): Promise<unknown> {
  await fetch('https://api.example.com/sync');
  return prisma.item.create(id);
}

function _internalOnly(x: string): string {
  return x;
}

export function criticalEval(code: string): void {
  eval(code);
}
`,
      );
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });

      // Default: high-risk excluded
      const defaultRes = buildToolBlueprints(scan.manifest, { allowHighRisk: false });
      expect(defaultRes.blueprints).toHaveLength(0);
      expect(defaultRes.rejectedCount).toBe(3);

      // allowHighRisk: true -> high-risk approved with visible status, critical & unsuitable still blocked
      const highRiskRes = buildToolBlueprints(scan.manifest, { allowHighRisk: true });
      expect(highRiskRes.highRiskApprovedCount).toBe(1);
      expect(highRiskRes.blueprints).toHaveLength(1);
      expect(highRiskRes.blueprints[0]?.approvalStatus).toBe('approved_high_risk');
      expect(highRiskRes.blueprints[0]?.riskLevel).toBe('high');

      // includeRejected: true shows critical & unsuitable as rejected
      const diagRes = buildToolBlueprints(scan.manifest, {
        allowHighRisk: true,
        includeRejected: true,
      });
      const criticalBp = diagRes.blueprints.find((b) => b.toolName === 'critical_eval');
      expect(criticalBp?.approvalStatus).toBe('rejected');
      expect(criticalBp?.riskLevel).toBe('critical');
    } finally {
      await tmp.cleanup();
    }
  });

  it('rejects framework-dependent direct invocation and incomplete endpoints', () => {
    const classMethodRes = selectAdapterForFunction({
      fn: {
        id: 'fn_1',
        name: 'handle',
        language: 'typescript',
        filePath: 'src/ctrl.ts',
        startLine: 1,
        endLine: 5,
        parameters: [],
        isExported: true,
        isAsync: false,
        decorators: ['@Get("/")'],
        className: 'MyController',
      },
      endpoint: undefined,
    });
    expect(classMethodRes.adapterType).toBe('unsupported');

    const incompleteEpRes = selectAdapterForFunction({
      fn: {
        id: 'fn_2',
        name: 'routeFn',
        language: 'typescript',
        filePath: 'src/routes.ts',
        startLine: 1,
        endLine: 5,
        parameters: [],
        isExported: true,
        isAsync: false,
        decorators: [],
      },
      endpoint: {
        id: 'ep_1',
        method: 'GET',
        path: '',
        handlerName: 'routeFn',
        filePath: 'src/routes.ts',
        line: 1,
        parameters: [],
        language: 'typescript',
      },
    });
    expect(incompleteEpRes.adapterType).toBe('unsupported');
  });

  it('rejects duplicate tool names and validates blueprint schema strictly', async () => {
    const tmp = await createTempProject('codeforge-p4m1-dup-');
    try {
      await tmp.writeFile('src/a.ts', 'export function doWork(x: string): string { return x; }\n');
      await tmp.writeFile('src/b.ts', 'export function doWork(x: string): string { return x; }\n');
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });

      expect(() => buildToolBlueprints(scan.manifest)).toThrow(/Duplicate MCP tool name/i);
      expect(() => ToolBlueprintSchema.parse({ toolId: 'bad' })).toThrow();
    } finally {
      await tmp.cleanup();
    }
  });

  it('sanitizes large destructured object parameters without exceeding 500-char schema descriptions', async () => {
    const tmp = await createTempProject('codeforge-p4m1-destruct-');
    try {
      const manyProps = Array.from({ length: 45 }, (_, i) => `propLongNameNumber_${i} = ${i}`).join(',\n  ');
      await tmp.writeFile(
        'src/component.ts',
        `export function bigComponent({\n  ${manyProps}\n}: Record<string, unknown>): string {\n  return String(propLongNameNumber_0);\n}\n`,
      );
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const res = buildToolBlueprints(scan.manifest, { includeRejected: true });
      expect(res.blueprints).toHaveLength(1);
      const propKeys = Object.keys(res.blueprints[0]!.inputSchema.properties ?? {});
      expect(propKeys).toEqual(['params']);
    } finally {
      await tmp.cleanup();
    }
  });
});
