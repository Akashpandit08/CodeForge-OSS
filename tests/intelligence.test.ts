import { describe, expect, it } from 'vitest';
import { scanProject } from '@codeforge/core';
import { validateManifest } from '@codeforge/manifest';
import { createTempProject } from '@codeforge/testing';

describe('Phase 2 – Code Intelligence Engine', () => {
  it('analyzes nested calls, controller-service-DB mappings, auth, side effects, circular deps, and unsafe functions in TypeScript', async () => {
    const tmp = await createTempProject('codeforge-p2-ts-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({
          name: 'p2-ts-app',
          dependencies: { '@nestjs/common': '^10.0.0', '@nestjs/core': '^10.0.0' },
        }),
      );

      await tmp.writeFile(
        'src/cycle-a.ts',
        `import { bFunc } from './cycle-b';
export function aFunc(x: number): number {
  return x > 0 ? bFunc(x - 1) : 0;
}
`,
      );
      await tmp.writeFile(
        'src/cycle-b.ts',
        `import { aFunc } from './cycle-a';
export function bFunc(x: number): number {
  return aFunc(x);
}
`,
      );

      await tmp.writeFile(
        'src/orders.repo.ts',
        `const prisma = { order: { findMany: async () => [], create: async (d: unknown) => d } };

/**
 * Fetch all customer orders from the database.
 */
export async function listOrdersFromDb(limit: number): Promise<unknown[]> {
  return prisma.order.findMany();
}

/**
 * Persist a new order record in the database.
 */
export async function saveOrderToDb(payload: string): Promise<unknown> {
  return prisma.order.create(payload);
}
`,
      );

      await tmp.writeFile(
        'src/orders.service.ts',
        `import { listOrdersFromDb, saveOrderToDb } from './orders.repo';

function _internalNormalize(raw: string): string {
  return raw.trim();
}

/**
 * Retrieve formatted orders for a customer.
 */
export async function getCustomerOrders(limit: number): Promise<unknown[]> {
  return listOrdersFromDb(limit);
}

/**
 * Create an order and notify external webhook.
 */
export async function createOrderWithWebhook(rawId: string): Promise<unknown> {
  const clean = _internalNormalize(rawId);
  await fetch('https://example.com/webhook');
  return saveOrderToDb(clean);
}

export function untypedHelper(x) {
  return x;
}

export function runUnsafeShell(cmd: string): void {
  eval(cmd);
}
`,
      );

      await tmp.writeFile(
        'src/orders.controller.ts',
        `import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { getCustomerOrders, createOrderWithWebhook } from './orders.service';

@Controller('/orders')
@UseGuards('AuthGuard')
export class OrdersController {
  /**
   * List customer orders.
   */
  @Get('/')
  async list(limit: number): Promise<unknown[]> {
    return getCustomerOrders(limit);
  }

  /**
   * Create a new order.
   */
  @Post('/')
  async create(rawId: string): Promise<unknown> {
    return createOrderWithWebhook(rawId);
  }
}
`,
      );

      const res1 = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const res2 = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });

      const manifest = validateManifest(res1.manifest);
      const intel = manifest.intelligence!;
      expect(intel).toBeDefined();
      expect(intel.version).toBe('2.0');

      // 1. Circular dependencies detected
      expect(intel.dependencies.circularDependencies.length).toBeGreaterThanOrEqual(1);
      const hasCycle = intel.dependencies.circularDependencies.some(
        (c) => c.cycle.includes('src/cycle-a.ts') && c.cycle.includes('src/cycle-b.ts'),
      );
      expect(hasCycle).toBe(true);

      // 2. Function relationships (controller -> service -> repo)
      expect(
        intel.functionRelationships.some(
          (r) =>
            r.callerName === 'OrdersController.list' &&
            r.calleeName === 'getCustomerOrders' &&
            r.callType === 'cross_file',
        ),
      ).toBe(true);

      // 3. API mappings with downstream services, DB interactions, and authRequired
      const listMapping = intel.apiMappings.find((m) => m.handlerName === 'list');
      expect(listMapping).toBeDefined();
      expect(listMapping?.authRequired).toBe(true);
      expect(listMapping?.databaseInteractions.length).toBeGreaterThanOrEqual(1);

      // 4. Database interactions detected
      expect(intel.databaseInteractions.some((d) => d.operationType === 'read')).toBe(true);
      expect(intel.databaseInteractions.some((d) => d.operationType === 'write')).toBe(true);

      // 5. Internal helper rejected
      const internalCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === '_internal_normalize',
      );
      expect(internalCand?.isSuitable).toBe(false);
      expect(internalCand?.rejectionReasons.length).toBeGreaterThan(0);

      // 6. Side effects & risk level
      const webhookCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'create_order_with_webhook',
      );
      expect(webhookCand?.hasSideEffects).toBe(true);
      expect(webhookCand?.riskLevel).toBe('medium');

      // 7. Missing types warning
      const untypedCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'untyped_helper',
      );
      expect(untypedCand?.warnings.some((w) => w.includes('Missing type annotations'))).toBe(true);

      // 8. Unsafe function flagged & rejected
      const unsafeCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'run_unsafe_shell',
      );
      expect(unsafeCand?.isSuitable).toBe(false);
      expect(unsafeCand?.riskLevel).toBe('critical');
      expect(intel.unsafeFunctions.some((u) => u.functionName === 'runUnsafeShell')).toBe(true);

      // 9. Deterministic scoring
      expect(res1.manifest.intelligence).toEqual(res2.manifest.intelligence);
    } finally {
      await tmp.cleanup();
    }
  });

  it('analyzes Python database interactions, auth dependencies, and unsafe calls', async () => {
    const tmp = await createTempProject('codeforge-p2-py-');
    try {
      await tmp.writeFile('requirements.txt', 'fastapi==0.115.0\nsqlalchemy==2.0.0\n');
      await tmp.writeFile(
        'app/main.py',
        `import os
from fastapi import FastAPI

app = FastAPI()

def _private_util(x):
    return x

@app.get("/records/{record_id}")
async def fetch_record(record_id: str) -> dict:
    """Fetch a record from the database after auth check."""
    verify_token(record_id)
    return session.query(record_id)

def dangerous_cmd(cmd: str) -> None:
    """Execute shell command."""
    os.system(cmd)
`,
      );

      const res = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const intel = res.manifest.intelligence!;

      expect(intel.databaseInteractions.some((d) => d.pattern.includes('session.query'))).toBe(
        true,
      );
      expect(intel.unsafeFunctions.some((u) => u.functionName === 'dangerous_cmd')).toBe(true);

      const unsafeCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'dangerous_cmd',
      );
      expect(unsafeCand?.isSuitable).toBe(false);
      expect(unsafeCand?.riskLevel).toBe('critical');

      const fetchCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'fetch_record',
      );
      expect(fetchCand?.isSuitable).toBe(true);
      expect(fetchCand?.score).toBeGreaterThanOrEqual(70);
    } finally {
      await tmp.cleanup();
    }
  });

  it('remains backward-compatible with Phase 1 manifests without intelligence field', () => {
    const phase1Manifest = {
      schemaVersion: '1.0',
      project: { name: 'legacy', root: '.', languages: ['typescript'], frameworks: [] },
      statistics: {
        filesScanned: 0,
        filesFailed: 0,
        linesOfCode: 0,
        functionsFound: 0,
        classesFound: 0,
        endpointsFound: 0,
        importsFound: 0,
        mcpCandidatesFound: 0,
      },
      files: [],
      functions: [],
      classes: [],
      endpoints: [],
      imports: [],
      mcpCandidates: [],
      scanMetadata: {
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
        durationMs: 0,
        codeforgeVersion: '0.1.0',
      },
    };
    expect(() => validateManifest(phase1Manifest)).not.toThrow();
  });

  it('prevents false call relationships, scopes method-level auth guards, detects recursion, and classifies high-risk combined side effects', async () => {
    const tmp = await createTempProject('codeforge-p2-audit-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({
          name: 'audit-regression',
          dependencies: { '@nestjs/common': '^10.0.0', '@nestjs/core': '^10.0.0' },
        }),
      );

      await tmp.writeFile(
        'src/missing-import.ts',
        `import { nonExistent } from './does-not-exist';
export function log(msg: string): void {
  console.log(msg);
}
export function factorial(n: number): number {
  if (n <= 1) return 1;
  return n * factorial(n - 1);
}
`,
      );

      await tmp.writeFile(
        'src/mixed-auth.controller.ts',
        `import { Controller, Get, Delete, UseGuards } from '@nestjs/common';

const prisma = { user: { create: async (d: unknown) => d } };

@Controller('/mixed')
export class MixedController {
  @Get('/public')
  publicInfo(): string {
    console.log('public');
    return 'ok';
  }

  @Delete('/admin')
  @UseGuards('AdminGuard')
  async adminDelete(id: string): Promise<unknown> {
    await fetch('https://audit.example.com/log');
    return prisma.user.create(id);
  }
}
`,
      );

      const res = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const intel = res.manifest.intelligence!;

      // 1. console.log must NOT create a false relationship to user's `log` function
      expect(
        intel.functionRelationships.some(
          (r) => r.callerName === 'MixedController.publicInfo' && r.calleeName === 'log',
        ),
      ).toBe(false);

      // 2. Recursive call detected
      expect(
        intel.functionRelationships.some(
          (r) => r.callerName === 'factorial' && r.calleeName === 'factorial' && r.callType === 'recursive',
        ),
      ).toBe(true);

      // 3. Method-level @UseGuards on adminDelete must NOT leak to publicInfo
      const publicApi = intel.apiMappings.find((m) => m.handlerName === 'publicInfo');
      const adminApi = intel.apiMappings.find((m) => m.handlerName === 'adminDelete');
      expect(publicApi?.authRequired).toBe(false);
      expect(adminApi?.authRequired).toBe(true);

      // 4. Combined DB write + external fetch -> high risk
      const adminCand = intel.toolCandidates.find(
        (c) => c.suggestedToolName === 'mixed_controller_admin_delete',
      );
      expect(adminCand?.riskLevel).toBe('high');
      expect(adminCand?.authRequired).toBe(true);
    } finally {
      await tmp.cleanup();
    }
  });
});
