import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  BoundedRuntimeExecutor,
  LocalRuntimeInterface,
  RuntimeError,
  assertLocalToolPolicy,
  parseRuntimeConfig,
} from '@codeforge/runtime';
import { SchemaTestRunner, createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

async function writeControlledMcpFixture(
  dir: Awaited<ReturnType<typeof createTempProject>>,
  opts: { withDist?: boolean; withDeps?: boolean; pkgContent?: string } = {},
) {
  await dir.writeFile(
    'package.json',
    opts.pkgContent ??
      JSON.stringify({
        name: 'fixture-mcp-server',
        version: '0.1.0',
        type: 'module',
        dependencies: {
          '@modelcontextprotocol/server': '0.1.0',
          ajv: '8.20.0',
        },
      }),
  );

  if (opts.withDeps !== false) {
    await dir.writeFile('node_modules/@modelcontextprotocol/server/package.json', '{}');
    await dir.writeFile('node_modules/ajv/package.json', '{}');
  }

  if (opts.withDist !== false) {
    // Controlled stdio JSON-RPC fixture that keeps protocol on stdout and logs diagnostics to stderr
    await dir.writeFile(
      'dist/server.js',
      `process.stderr.write('diagnostic-ready token=sk-fixture-secret-123456789012\\n');
process.stdin.setEncoding('utf8');
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk;
  const lines = buf.split(/\\r?\\n/);
  buf = lines.pop() ?? '';
  for (const line of lines) {
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    if (req.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} } } }) + '\\n');
    }
  }
});
process.on('SIGTERM', () => process.exit(0));
`,
    );
  }
}

describe('Phase 6 – Milestone 2: Local Runtime Implementation', () => {
  it('starts a valid generated MCP fixture over stdio, separates stdout/stderr, redacts secrets, and shuts down idempotently', async () => {
    const tmp = await createTempProject('cf-local-ok-');
    try {
      await writeControlledMcpFixture(tmp);

      const stderrLines: string[] = [];
      const cfg = parseRuntimeConfig({
        mode: 'local',
        projectId: 'fixture-mcp',
        generatedProjectDir: tmp.rootDir,
        transport: 'stdio',
        timeoutMs: 3000,
        maxConcurrentExecutions: 2,
      });

      const rt = new LocalRuntimeInterface(cfg, undefined, {
        onStderrLine: (line) => stderrLines.push(line),
      });

      await rt.initialize();
      const validation = await rt.validate();
      expect(validation.valid).toBe(true);

      const startRes = await rt.start();
      expect(startRes.state).toBe('running');
      expect(startRes.foundationOnly).toBe(false);
      expect(startRes.transport).toBe('stdio');

      const child = rt.getChildProcess();
      expect(child).not.toBeNull();

      // Send MCP initialize request over stdin and verify JSON-RPC response on stdout
      const stdoutResponse = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for stdio response')), 3000);
        child!.stdout!.once('data', (chunk: Buffer) => {
          clearTimeout(timer);
          resolve(chunk.toString('utf8'));
        });
        child!.stdin!.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`,
        );
      });

      const parsed = JSON.parse(stdoutResponse.trim()) as { id: number; result: { protocolVersion: string } };
      expect(parsed.id).toBe(1);
      expect(parsed.result.protocolVersion).toBe('2025-03-26');

      // Diagnostics went to stderr and secret was redacted
      expect(stderrLines.some((l) => l.includes('diagnostic-ready') && l.includes('[REDACTED]'))).toBe(true);
      expect(stderrLines.some((l) => l.includes('sk-fixture-secret'))).toBe(false);

      const health = await rt.healthCheck();
      expect(health.status).toBe('healthy');
      expect(health.details.processAlive).toBe(true);

      // Idempotent stop & dispose
      await rt.stop('done');
      await rt.stop('repeat');
      expect(rt.state).toBe('stopped');
      await rt.dispose();
      await rt.dispose();
      expect(rt.state).toBe('disposed');
    } finally {
      await tmp.cleanup();
    }
  });

  it('rejects missing entry points, invalid package.json, missing dependencies, symlinks, and missing executables', async () => {
    // 1. Missing dist/server.js
    const noDist = await createTempProject('cf-local-nodist-');
    try {
      await writeControlledMcpFixture(noDist, { withDist: false });
      const rt = new LocalRuntimeInterface(
        parseRuntimeConfig({ mode: 'local', projectId: 'p1', generatedProjectDir: noDist.rootDir }),
      );
      await rt.initialize();
      const val = await rt.validate();
      expect(val.valid).toBe(false);
      expect(val.errors.some((e) => e.includes('dist/server.js'))).toBe(true);
    } finally {
      await noDist.cleanup();
    }

    // 2. Invalid package.json
    const badPkg = await createTempProject('cf-local-badpkg-');
    try {
      await writeControlledMcpFixture(badPkg, { pkgContent: '{not-valid-json' });
      const rt = new LocalRuntimeInterface(
        parseRuntimeConfig({ mode: 'local', projectId: 'p2', generatedProjectDir: badPkg.rootDir }),
      );
      await rt.initialize();
      const val = await rt.validate();
      expect(val.valid).toBe(false);
      expect(val.errors.some((e) => e.includes('package.json'))).toBe(true);
    } finally {
      await badPkg.cleanup();
    }

    // 3. Missing dependencies (never auto-installs)
    const noDeps = await createTempProject('cf-local-nodeps-');
    try {
      await writeControlledMcpFixture(noDeps, { withDeps: false });
      const rt = new LocalRuntimeInterface(
        parseRuntimeConfig({ mode: 'local', projectId: 'p3', generatedProjectDir: noDeps.rootDir }),
      );
      await rt.initialize();
      const val = await rt.validate();
      expect(val.valid).toBe(false);
      expect(val.errors.some((e) => e.includes('Automatic installation is disabled'))).toBe(true);
    } finally {
      await noDeps.cleanup();
    }

    // 4. Symlink directory rejection
    const realTarget = await createTempProject('cf-local-real-');
    const symlinkParent = await createTempProject('cf-local-symparent-');
    try {
      const linkPath = path.join(symlinkParent.rootDir, 'linked-dir');
      await fs.symlink(realTarget.rootDir, linkPath, 'junction');
      const rt = new LocalRuntimeInterface(
        parseRuntimeConfig({ mode: 'local', projectId: 'p4', generatedProjectDir: linkPath }),
      );
      await rt.initialize();
      const val = await rt.validate();
      expect(val.valid).toBe(false);
      expect(val.errors.some((e) => e.includes('symlink'))).toBe(true);
    } finally {
      await symlinkParent.cleanup();
      await realTarget.cleanup();
    }

    // 5. Missing node executable (ENOENT)
    const missingBin = await createTempProject('cf-local-nobin-');
    try {
      await writeControlledMcpFixture(missingBin);
      const rt = new LocalRuntimeInterface(
        parseRuntimeConfig({ mode: 'local', projectId: 'p5', generatedProjectDir: missingBin.rootDir }),
        undefined,
        { nodeBin: 'node-executable-does-not-exist-12345' },
      );
      await rt.initialize();
      expect((await rt.validate()).valid).toBe(true);
      await expect(rt.start()).rejects.toThrow(RuntimeError);
    } finally {
      await missingBin.cleanup();
    }
  });

  it('enforces tool approval, risk gates, input schema validation, concurrency limits, timeouts, and cancellation', async () => {
    // Policy checks (MCP annotations never bypass authorization)
    expect(() =>
      assertLocalToolPolicy({
        toolName: 'bad_tool',
        suitable: true,
        riskLevel: 'critical',
        approvalStatus: 'approved',
        allowHighRisk: true,
        authRequired: false,
        annotations: { readOnlyHint: true },
      }),
    ).toThrow(/critical/);

    expect(() =>
      assertLocalToolPolicy({
        toolName: 'unknown_tool',
        suitable: true,
        riskLevel: 'unknown',
        approvalStatus: 'approved',
        allowHighRisk: true,
        authRequired: false,
      }),
    ).toThrow(/unknown/);

    expect(() =>
      assertLocalToolPolicy({
        toolName: 'rejected_tool',
        suitable: true,
        riskLevel: 'low',
        approvalStatus: 'rejected',
        allowHighRisk: false,
        authRequired: false,
      }),
    ).toThrow(/rejected/);

    expect(() =>
      assertLocalToolPolicy({
        toolName: 'high_tool',
        suitable: true,
        riskLevel: 'high',
        approvalStatus: 'approved_high_risk',
        allowHighRisk: false,
        authRequired: false,
      }),
    ).toThrow(/explicit approval/);

    expect(() =>
      assertLocalToolPolicy({
        toolName: 'high_tool',
        suitable: true,
        riskLevel: 'high',
        approvalStatus: 'approved_high_risk',
        allowHighRisk: true,
        authRequired: false,
      }),
    ).not.toThrow();

    // Input validation before invocation
    const schemaRunner = new SchemaTestRunner();
    const compiled = schemaRunner.compileSchema({
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    });
    expect(schemaRunner.validatePayload(compiled.validator!, { id: 123 }).valid).toBe(false);

    // Concurrency limit & timeout & AbortSignal cancellation
    const executor = new BoundedRuntimeExecutor(2, 500);
    let maxActive = 0;
    await Promise.all(
      Array.from({ length: 5 }, () =>
        executor.run(async () => {
          maxActive = Math.max(maxActive, executor.activeCount);
          await new Promise((r) => setTimeout(r, 20));
          return 'ok';
        }),
      ),
    );
    expect(maxActive).toBeLessThanOrEqual(2);

    await expect(
      executor.run(
        async () => {
          await new Promise((r) => setTimeout(r, 200));
          return 'late';
        },
        { timeoutMs: 25 },
      ),
    ).rejects.toThrow(/timed out/);

    const ac = new AbortController();
    ac.abort();
    await expect(executor.run(async () => 'never', { signal: ac.signal })).rejects.toThrow(
      /cancelled/,
    );
  });

  it('serves a local MCP fixture via CLI with --config, --timeout, --concurrency, and rejects invalid transport', async () => {
    const tmp = await createTempProject('cf-local-cli-');
    try {
      await writeControlledMcpFixture(tmp);
      const cfgPath = await tmp.writeFile(
        'runtime.config.json',
        JSON.stringify({
          mode: 'local',
          projectId: 'cli-local-test',
          generatedProjectDir: tmp.rootDir,
          transport: 'stdio',
        }),
      );

      // Unsupported transport fails cleanly
      await expect(
        execFileAsync('node', [
          CLI_BIN,
          'serve',
          '--mode',
          'local',
          '--path',
          tmp.rootDir,
          '--transport',
          'streamable_http',
        ]),
      ).rejects.toThrow();

      // Spawn CLI serve --mode local over stdio and exchange initialize JSON-RPC
      const child = spawn(
        process.execPath,
        [
          CLI_BIN,
          'serve',
          '--mode',
          'local',
          '--path',
          tmp.rootDir,
          '--config',
          cfgPath,
          '--timeout',
          '4000',
          '--concurrency',
          '2',
          '--verbose',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], shell: false },
      );

      const response = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('CLI serve stdio timed out')), 5000);
        child.stdout.once('data', (chunk: Buffer) => {
          clearTimeout(timer);
          resolve(chunk.toString('utf8'));
        });
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'initialize', params: {} })}\n`,
        );
      });

      const parsed = JSON.parse(response.trim()) as { id: number };
      expect(parsed.id).toBe(9);
      await new Promise<void>((resolve) => {
        child.once('close', () => resolve());
        child.kill('SIGTERM');
      });
    } finally {
      await tmp.cleanup();
    }
  });
});
