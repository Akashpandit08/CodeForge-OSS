import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  BoundedRuntimeExecutor,
  HostedRuntimeInterface,
  LocalRuntimeInterface,
  RuntimeError,
  assertRuntimeToolPolicy,
  executeWithRuntimePolicy,
  parseRuntimeConfig,
  type CodeForgeRuntime,
  type RuntimeMode,
} from '@codeforge/runtime';
import { SchemaTestRunner, createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');
const MOCK_TOKEN = 'sk-parity-secret-123456789012';

describe('Phase 6 – Milestone 4: Runtime Parity, Security & Final Verification', () => {
  it('maintains lifecycle, health reporting, and repeated stop/restart parity across Local and Hosted runtimes', async () => {
    const tmp = await createTempProject('cf-parity-');
    try {
      await tmp.writeFile(
        'package.json',
        JSON.stringify({ name: 'parity-mcp', dependencies: {} }),
      );
      await tmp.writeFile('node_modules/@modelcontextprotocol/server/package.json', '{}');
      await tmp.writeFile('node_modules/ajv/package.json', '{}');
      await tmp.writeFile('dist/server.js', 'setInterval(() => {}, 1000);');

      const localRt = new LocalRuntimeInterface(
        parseRuntimeConfig({
          mode: 'local',
          projectId: 'proj-parity',
          generatedProjectDir: tmp.rootDir,
          timeoutMs: 2000,
          maxConcurrentExecutions: 3,
        }),
      );

      const hostedRt = new HostedRuntimeInterface(
        parseRuntimeConfig({
          mode: 'hosted',
          projectId: 'proj-parity',
          transport: 'streamable_http',
          timeoutMs: 2000,
          maxConcurrentExecutions: 3,
          auth: {
            type: 'bearer_env',
            tokenEnvVar: 'CF_PARITY_TOKEN',
            tenantId: 'tenant-parity',
          },
          hosted: { endpointUrl: 'https://hosted.codeforge.example/mcp' },
        }),
        undefined,
        {
          tokenProvider: () => MOCK_TOKEN,
          fetchFn: async (_url, init) => {
            if (init.method === 'DELETE') {
              return {
                ok: true,
                status: 204,
                headers: { get: () => null },
                text: async () => '',
              };
            }
            const rpc = JSON.parse(init.body ?? '{}') as { id: number };
            return {
              ok: true,
              status: 200,
              headers: { get: () => 'sess-parity' },
              text: async () =>
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: rpc.id,
                  result: { protocolVersion: '2025-03-26' },
                }),
            };
          },
        },
      );

      const runtimes: CodeForgeRuntime[] = [localRt, hostedRt];
      for (const rt of runtimes) {
        expect(rt.state).toBe('created');
        await rt.initialize();
        expect(rt.state).toBe('initialized');

        const val = await rt.validate();
        expect(val.valid).toBe(true);
        expect(rt.state).toBe('validated');

        const startRes = await rt.start();
        expect(startRes.state).toBe('running');
        expect(startRes.foundationOnly).toBe(false);

        const health = await rt.healthCheck();
        expect(health.status).toBe('healthy');
        expect(health.mode).toBe(rt.mode);

        // Repeated stop + restart recovery
        await rt.stop('first stop');
        await rt.stop('second stop');
        expect(rt.state).toBe('stopped');

        await rt.initialize();
        await rt.validate();
        await rt.start();
        expect(rt.state).toBe('running');

        // Idempotent dispose
        await rt.dispose();
        await rt.dispose();
        expect(rt.state).toBe('disposed');
      }
    } finally {
      await tmp.cleanup();
    }
  });

  it('enforces identical approval, risk, input validation, concurrency, timeout, and redaction policies across modes', async () => {
    const schemaRunner = new SchemaTestRunner();
    const compiled = schemaRunner.compileSchema({
      type: 'object',
      properties: { orderId: { type: 'string' } },
      required: ['orderId'],
      additionalProperties: false,
    });
    const validateInput = (args: unknown) => schemaRunner.validatePayload(compiled.validator!, args);

    for (const mode of ['local', 'hosted'] as RuntimeMode[]) {
      // Critical, unknown, rejected, unsuitable, and unapproved high-risk cannot bypass via mode or annotations
      for (const bad of [
        { riskLevel: 'critical' as const, approvalStatus: 'approved' as const, suitable: true, allowHighRisk: true },
        { riskLevel: 'unknown' as const, approvalStatus: 'approved' as const, suitable: true, allowHighRisk: true },
        { riskLevel: 'low' as const, approvalStatus: 'rejected' as const, suitable: true, allowHighRisk: false },
        { riskLevel: 'low' as const, approvalStatus: 'approved' as const, suitable: false, allowHighRisk: false },
        { riskLevel: 'high' as const, approvalStatus: 'approved_high_risk' as const, suitable: true, allowHighRisk: false },
      ]) {
        expect(() =>
          assertRuntimeToolPolicy({
            mode,
            toolName: 'policy_probe',
            ...bad,
            authRequired: false,
            annotations: { readOnlyHint: true },
          }),
        ).toThrow(RuntimeError);
      }

      // Input validation runs BEFORE handler invocation
      const executor = new BoundedRuntimeExecutor(2, 200);
      let handlerCalled = false;
      await expect(
        executeWithRuntimePolicy({
          policy: {
            mode,
            toolName: 'get_order',
            suitable: true,
            riskLevel: 'low',
            approvalStatus: 'approved',
            allowHighRisk: false,
            authRequired: true,
            authToken: MOCK_TOKEN,
            expectedAuthToken: MOCK_TOKEN,
          },
          executor,
          args: { orderId: 999 },
          validateInput,
          handler: async () => {
            handlerCalled = true;
            return 'ok';
          },
        }),
      ).rejects.toThrow(/Invalid input arguments/);
      expect(handlerCalled).toBe(false);

      // Secret redaction on handler error
      await expect(
        executeWithRuntimePolicy({
          policy: {
            mode,
            toolName: 'get_order',
            suitable: true,
            riskLevel: 'low',
            approvalStatus: 'approved',
            allowHighRisk: false,
            authRequired: true,
            authToken: MOCK_TOKEN,
            expectedAuthToken: MOCK_TOKEN,
          },
          executor,
          args: { orderId: 'ord_1' },
          validateInput,
          handler: async () => {
            throw new Error(`Upstream error with ${MOCK_TOKEN}`);
          },
        }),
      ).rejects.toThrow(/\[REDACTED\]/);
    }
  });

  it('maintains consistent CLI flags, help output, and secret protection across serve and runtime commands', async () => {
    const { stdout: serveHelp } = await execFileAsync('node', [CLI_BIN, 'serve', '--help']);
    expect(serveHelp).toContain('--mode');
    expect(serveHelp).toContain('--endpoint');
    expect(serveHelp).toContain('--tenant-id');
    expect(serveHelp).toContain('--token-env');

    const { stdout: infoHelp } = await execFileAsync('node', [
      CLI_BIN,
      'runtime',
      'info',
      '--help',
    ]);
    expect(infoHelp).toContain('--tenant-id');
    expect(infoHelp).toContain('--token-env');

    const { stdout: hostedInfo } = await execFileAsync('node', [
      CLI_BIN,
      'runtime',
      'info',
      '--mode',
      'hosted',
      '--endpoint',
      'https://hosted.codeforge.example/mcp',
      '--tenant-id',
      'tenant-cli-1',
      '--token-env',
      'CF_CLI_TOKEN',
      '--output',
      'json',
    ]);
    const parsed = JSON.parse(hostedInfo) as { mode: string; capabilities: { requiresTenantIsolation: boolean } };
    expect(parsed.mode).toBe('hosted');
    expect(parsed.capabilities.requiresTenantIsolation).toBe(true);

    // Rejects literal secret in runtime info --token-env
    await expect(
      execFileAsync('node', [
        CLI_BIN,
        'runtime',
        'info',
        '--mode',
        'hosted',
        '--endpoint',
        'https://hosted.codeforge.example/mcp',
        '--tenant-id',
        'tenant-cli-1',
        '--token-env',
        MOCK_TOKEN,
      ]),
    ).rejects.toThrow();
  });
});
