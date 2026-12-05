import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  HostedCredentialResolver,
  HostedRuntimeInterface,
  RuntimeAuthError,
  RuntimeConfigError,
  RuntimeError,
  parseRuntimeConfig,
  type HostedFetchFn,
} from '@codeforge/runtime';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');
const MOCK_TOKEN = 'sk-hosted-client-secret-123456789012';

function makeResponse(
  status: number,
  body: string,
  headersMap: Record<string, string> = {},
) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name: string) {
        const key = Object.keys(headersMap).find(
          (k) => k.toLowerCase() === name.toLowerCase(),
        );
        return key ? headersMap[key]! : null;
      },
    },
    text: async () => body,
  };
}

function makeHostedConfig() {
  return parseRuntimeConfig({
    mode: 'hosted',
    projectId: 'proj-hosted-1',
    transport: 'streamable_http',
    timeoutMs: 2000,
    auth: {
      type: 'bearer_env',
      tokenEnvVar: 'CF_HOSTED_TEST_TOKEN',
      tenantId: 'tenant-xyz',
    },
    hosted: {
      endpointUrl: 'https://hosted.codeforge.example/mcp',
      allowSourceUpload: false,
      verifyTls: true,
    },
  });
}

describe('Phase 6 – Milestone 3: Hosted Runtime Client & Connection Layer', () => {
  it('rejects HTTP endpoints, invalid URLs, and missing or malformed credentials', async () => {
    expect(() =>
      parseRuntimeConfig({
        mode: 'hosted',
        projectId: 'p1',
        auth: { type: 'bearer_env', tokenEnvVar: 'CF_TOKEN', tenantId: 't1' },
        hosted: { endpointUrl: 'http://localhost:8080/mcp' },
      }),
    ).toThrow(RuntimeConfigError);

    expect(() =>
      parseRuntimeConfig({
        mode: 'hosted',
        projectId: 'p1',
        auth: { type: 'bearer_env', tokenEnvVar: 'CF_TOKEN', tenantId: 't1' },
        hosted: { endpointUrl: 'not-a-url' },
      }),
    ).toThrow(RuntimeConfigError);

    const missingResolver = new HostedCredentialResolver({
      authType: 'bearer_env',
      tokenEnvVar: 'NON_EXISTENT_HOSTED_TOKEN_VAR_999',
    });
    await expect(missingResolver.resolveToken()).rejects.toThrow(RuntimeAuthError);

    const malformedResolver = new HostedCredentialResolver({
      authType: 'bearer_env',
      tokenProvider: () => 'bad token',
    });
    await expect(malformedResolver.resolveToken()).rejects.toThrow(RuntimeAuthError);
  });

  it('connects over HTTPS, propagates tenant/project/runtime headers, supports token rotation, and disconnects gracefully', async () => {
    const capturedCalls: Array<{
      method: string;
      headers: Record<string, string>;
      redirect: string;
    }> = [];
    let tokenVersion = 0;

    const mockFetch: HostedFetchFn = async (_url, init) => {
      capturedCalls.push({
        method: init.method,
        headers: init.headers,
        redirect: init.redirect,
      });
      if (init.method === 'DELETE') {
        return makeResponse(204, '');
      }
      const rpcReq = JSON.parse(init.body ?? '{}') as { id: number; method: string };
      if (rpcReq.method === 'initialize') {
        return makeResponse(
          200,
          JSON.stringify({ jsonrpc: '2.0', id: rpcReq.id, result: { protocolVersion: '2025-03-26' } }),
          { 'mcp-session-id': 'sess_12345' },
        );
      }
      return makeResponse(
        200,
        JSON.stringify({ jsonrpc: '2.0', id: rpcReq.id, result: {} }),
      );
    };

    const rt = new HostedRuntimeInterface(makeHostedConfig(), undefined, {
      fetchFn: mockFetch,
      tokenProvider: () => `${MOCK_TOKEN}_v${++tokenVersion}`,
      runtimeId: 'rt_test_01',
      userId: 'user_42',
    });

    await rt.initialize();
    const val = await rt.validate();
    expect(val.valid).toBe(true);

    const startRes = await rt.start();
    expect(startRes.state).toBe('running');
    expect(startRes.foundationOnly).toBe(false);

    const health = await rt.healthCheck();
    expect(health.status).toBe('healthy');
    expect(health.details.connected).toBe(true);
    expect(health.details.sessionActive).toBe(true);
    expect(health.details.tenantId).toBe('tenant-xyz');
    expect(health.details.runtimeId).toBe('rt_test_01');

    await rt.getClient()!.ping();

    // Verify headers & redirect: 'error'
    expect(capturedCalls[0]?.redirect).toBe('error');
    expect(capturedCalls[0]?.headers['X-CodeForge-Tenant-Id']).toBe('tenant-xyz');
    expect(capturedCalls[0]?.headers['X-CodeForge-Project-Id']).toBe('proj-hosted-1');
    expect(capturedCalls[0]?.headers['X-CodeForge-Runtime-Id']).toBe('rt_test_01');
    expect(capturedCalls[0]?.headers['X-CodeForge-User-Id']).toBe('user_42');
    expect(capturedCalls[0]?.headers.Authorization).toBe(`Bearer ${MOCK_TOKEN}_v1`);
    expect(capturedCalls[1]?.headers.Authorization).toBe(`Bearer ${MOCK_TOKEN}_v2`);
    expect(capturedCalls[1]?.headers['Mcp-Session-Id']).toBe('sess_12345');

    await rt.stop('done');
    expect(rt.state).toBe('stopped');
    expect(capturedCalls[2]?.method).toBe('DELETE');
    await rt.dispose();
    expect(rt.state).toBe('disposed');
  });

  it('retries transient 503 errors with bounded attempts, never retries 401/403, and redacts tokens', async () => {
    // 1. Transient 503 -> succeeds on 2nd attempt
    let attempts503 = 0;
    const retryRt = new HostedRuntimeInterface(makeHostedConfig(), undefined, {
      tokenProvider: () => MOCK_TOKEN,
      retryPolicy: { maxRetries: 2, baseDelayMs: 10, maxDelayMs: 20, jitterRatio: 0 },
      fetchFn: async (_url, init) => {
        attempts503 += 1;
        if (attempts503 === 1) {
          return makeResponse(503, `Temporary outage token=${MOCK_TOKEN}`);
        }
        const rpc = JSON.parse(init.body ?? '{}') as { id: number };
        return makeResponse(200, JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } }));
      },
    });
    await retryRt.initialize();
    await retryRt.validate();
    await retryRt.start();
    expect(attempts503).toBe(2);
    await retryRt.dispose();

    // 2. 401 and 403 -> NEVER retried and token is redacted
    for (const status of [401, 403] as const) {
      let authAttempts = 0;
      const authRt = new HostedRuntimeInterface(makeHostedConfig(), undefined, {
        tokenProvider: () => MOCK_TOKEN,
        retryPolicy: { maxRetries: 3, baseDelayMs: 5 },
        fetchFn: async () => {
          authAttempts += 1;
          return makeResponse(status, `Auth rejected ${MOCK_TOKEN}`);
        },
      });
      await authRt.initialize();
      await authRt.validate();
      try {
        await authRt.start();
        throw new Error('Expected start() to reject on auth failure');
      } catch (err) {
        expect(err).toBeInstanceOf(RuntimeAuthError);
        expect((err as Error).message).not.toContain(MOCK_TOKEN);
        expect(authAttempts).toBe(1);
      }
      await authRt.dispose();
    }
  });

  it('enforces response size limits, timeouts, and AbortSignal cancellation', async () => {
    // 1. Oversized response
    const sizeRt = new HostedRuntimeInterface(makeHostedConfig(), undefined, {
      tokenProvider: () => MOCK_TOKEN,
      maxResponseBytes: 32,
      fetchFn: async () => makeResponse(200, 'x'.repeat(128)),
    });
    await sizeRt.initialize();
    await sizeRt.validate();
    await expect(sizeRt.start()).rejects.toThrow(/exceeded maximum size/);
    await sizeRt.dispose();

    // 2. Timeout
    const slowCfg = parseRuntimeConfig({
      mode: 'hosted',
      projectId: 'p1',
      timeoutMs: 30,
      auth: { type: 'bearer_env', tokenEnvVar: 'CF_TOKEN', tenantId: 't1' },
      hosted: { endpointUrl: 'https://hosted.codeforge.example/mcp' },
    });
    const timeoutRt = new HostedRuntimeInterface(slowCfg, undefined, {
      tokenProvider: () => MOCK_TOKEN,
      retryPolicy: { maxRetries: 0 },
      fetchFn: async (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true });
        }),
    });
    await timeoutRt.initialize();
    await timeoutRt.validate();
    await expect(timeoutRt.start()).rejects.toThrow(RuntimeError);
    await timeoutRt.dispose();

    // 3. External AbortSignal cancellation
    const ac = new AbortController();
    ac.abort();
    const cancelRt = new HostedRuntimeInterface(makeHostedConfig(), undefined, {
      tokenProvider: () => MOCK_TOKEN,
      fetchFn: async () => makeResponse(200, '{}'),
    });
    await expect(cancelRt.initialize(ac.signal)).rejects.toThrow(/cancelled/);
  });

  it('rejects literal CLI tokens and fails cleanly without local fallback when hosted service is unavailable', async () => {
    await expect(
      execFileAsync('node', [
        CLI_BIN,
        'serve',
        '--mode',
        'hosted',
        '--endpoint',
        'https://hosted.codeforge.example/mcp',
        '--tenant-id',
        'tenant-1',
        '--token-env',
        MOCK_TOKEN,
      ]),
    ).rejects.toThrow();

    try {
      await execFileAsync('node', [
        CLI_BIN,
        'serve',
        '--mode',
        'hosted',
        '--endpoint',
        'https://127.0.0.1:1/unreachable-mcp',
        '--tenant-id',
        'tenant-1',
        '--token-env',
        'CF_HOSTED_TEST_TOKEN',
        '--timeout',
        '200',
      ]);
      throw new Error('Expected hosted CLI command to fail when service is unavailable');
    } catch (err) {
      const execErr = err as { stderr?: string };
      expect(execErr.stderr ?? '').toContain('local fallback is disabled');
    }
  });
});
