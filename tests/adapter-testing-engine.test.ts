import { describe, expect, it } from 'vitest';
import type { ToolBlueprint } from '@codeforge/mcp-generator';
import {
  TestOrchestrator,
  TestRegistry,
  TestableDirectTypeScriptAdapter,
  TestableHttpAdapter,
  TestablePythonBridgeAdapter,
  createMockPythonProcess,
  executeWithTestableSecurityGate,
  registerAdapterTests,
  registerSchemaTests,
} from '@codeforge/testing';

function makeBlueprint(overrides: Partial<ToolBlueprint> = {}): ToolBlueprint {
  return {
    toolId: 'tool_http_orders',
    toolName: 'get_order_by_id',
    shortDescription: 'Fetch a single customer order by its identifier.',
    detailedDescription:
      'Retrieves an order record by orderId from the verified backend endpoint.',
    inputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string', minLength: 1 },
      },
      required: ['orderId'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
      },
      required: ['ok'],
    },
    sourceFunctionId: 'fn_get_order',
    sourceFilePath: 'src/orders/controller.ts',
    sourceLanguage: 'typescript',
    framework: 'express',
    adapterType: 'http',
    adapterReason: 'Express route handler',
    endpoint: {
      endpointId: 'ep_orders_get',
      method: 'GET',
      path: '/orders/:orderId',
      handlerName: 'getOrderById',
      parameters: ['orderId'],
    },
    authRequired: true,
    riskLevel: 'low',
    suitable: true,
    sideEffects: [],
    evidenceRefs: [
      {
        filePath: 'src/orders/controller.ts',
        startLine: 10,
        endLine: 25,
        note: 'Verified order route handler',
      },
    ],
    confidence: 92,
    warnings: [],
    approvalStatus: 'approved',
    approvalReasons: ['Low risk read endpoint'],
    usedAiAnalysis: false,
    ...overrides,
  };
}

describe('Phase 5 – Milestone 3: Adapter Testing Engine', () => {
  it('runs deterministic HTTP, Direct TypeScript, Python, and unsupported adapter suites through TestOrchestrator', async () => {
    const httpBp = makeBlueprint();
    const directBp = makeBlueprint({
      toolId: 'tool_direct_calc',
      toolName: 'calculate_discount',
      adapterType: 'direct_typescript',
      endpoint: undefined,
      authRequired: false,
      riskLevel: 'high',
      approvalStatus: 'approved_high_risk',
      sourceFunctionId: 'fn_calc_discount',
      sourceFilePath: 'src/pricing/discount.ts',
    });
    const pythonBp = makeBlueprint({
      toolId: 'tool_py_score',
      toolName: 'score_invoice',
      adapterType: 'python_subprocess',
      sourceLanguage: 'python',
      framework: 'fastapi',
      endpoint: undefined,
      authRequired: false,
      riskLevel: 'medium',
      approvalStatus: 'approved',
      sourceFunctionId: 'fn_py_score',
      sourceFilePath: 'app/scoring.py',
    });
    const unsupportedBp = makeBlueprint({
      toolId: 'tool_unsupported',
      toolName: 'legacy_macro',
      adapterType: 'unsupported',
      endpoint: undefined,
      riskLevel: 'critical',
      approvalStatus: 'rejected',
      sourceFunctionId: 'fn_legacy_macro',
    });

    const registry = new TestRegistry();
    const specs = registerAdapterTests(registry, [
      httpBp,
      directBp,
      pythonBp,
      unsupportedBp,
    ]);
    expect(specs.length).toBeGreaterThan(20);

    const orchestrator = new TestOrchestrator();
    const report = await orchestrator.execute({ registry });

    expect(report.summary.failed).toBe(0);
    expect(report.summary.errors).toBe(0);
    expect(report.summary.overallStatus).toBe('passed');
    expect(report.summary.skipped).toBeGreaterThanOrEqual(2);

    // Every result carries adapterType and toolId, sorted deterministically by id
    const ids = report.results.map((r) => r.id);
    expect(ids).toEqual([...ids].sort((a, b) => a.localeCompare(b)));
    for (const res of report.results) {
      expect(res.toolId).toBeTruthy();
      expect(res.adapterType).toBeTruthy();
      expect(['adapter', 'runtime', 'permissions', 'integration']).toContain(res.category);
    }
  });

  it('integrates alongside Milestone 2 schema tests without conflicts', async () => {
    const bp = makeBlueprint();
    const registry = new TestRegistry();
    registerSchemaTests(registry, [bp]);
    registerAdapterTests(registry, [bp]);

    const orchestrator = new TestOrchestrator();
    const report = await orchestrator.execute({ registry });

    expect(report.summary.failed).toBe(0);
    expect(report.summary.errors).toBe(0);
    expect(report.summary.overallStatus).toBe('passed');
    expect(report.results.some((r) => r.category === 'schema')).toBe(true);
    expect(report.results.some((r) => r.category === 'adapter')).toBe(true);
    expect(report.results.some((r) => r.category === 'permissions')).toBe(true);
  });

  it('enforces runtime approval, auth, input validation ordering, and secret redaction', async () => {
    const secret = 'sk-regression-secret-987654321012';
    let adapterInvoked = false;

    const invalidInputOutcome = await executeWithTestableSecurityGate(
      {
        toolName: 'get_order_by_id',
        adapterType: 'http',
        riskLevel: 'low',
        approvalStatus: 'approved',
        authRequired: true,
        authToken: secret,
        expectedAuthToken: secret,
        inputSchema: {
          type: 'object',
          properties: { orderId: { type: 'string' } },
          required: ['orderId'],
        },
        args: { orderId: 12345 },
      },
      async () => {
        adapterInvoked = true;
        return 'should-not-execute';
      },
    );

    expect(invalidInputOutcome.isError).toBe(true);
    expect(adapterInvoked).toBe(false);
    expect(invalidInputOutcome.text).not.toContain(secret);
    expect(invalidInputOutcome.auditEvents[0]?.status).toBe('denied');
  });

  it('verifies low-level mocked HTTP, Direct TS, and Python adapter edge cases', async () => {
    const http = new TestableHttpAdapter({
      baseUrl: 'https://mock.local',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        text: async () => '{"ok":true}',
      }),
    });
    const httpRes = await http.invoke(
      { method: 'GET', path: '/health', pathParameters: [], authRequired: false },
      {},
    );
    expect(httpRes).toBe('{"ok":true}');

    const direct = new TestableDirectTypeScriptAdapter({
      modules: {
        './mock.js': {
          add: (a: number, b: number) => a + b,
        },
      },
    });
    const directRes = await direct.invoke(
      {
        functionId: 'fn_add',
        functionName: 'add',
        targetModulePath: './mock.js',
        parameterOrder: ['a', 'b'],
      },
      { b: 4, a: 3 },
    );
    expect(directRes).toBe('7');

    const py = new TestablePythonBridgeAdapter({
      spawnFn: () =>
        createMockPythonProcess({
          stdoutChunks: [JSON.stringify({ ok: true, result: 'pong' })],
          exitCode: 0,
        }),
    });
    const pyRes = await py.invoke(
      { functionId: 'fn_ping', modulePath: 'app.health', functionName: 'ping' },
      {},
    );
    expect(pyRes).toBe('pong');
  });
});
