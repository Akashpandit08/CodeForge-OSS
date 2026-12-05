import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  HostedRuntimeInterface,
  LocalRuntimeInterface,
  RuntimeConfigError,
  RuntimeLifecycleError,
  UnsupportedRuntimeModeError,
  createRuntime,
  formatSafeRuntimeConfigSummary,
  parseRuntimeConfig,
  parseRuntimeMode,
  redactRuntimeText,
} from '@codeforge/runtime';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve('apps/cli/dist/index.js');

describe('Phase 6 – Milestone 1: Runtime Architecture & Execution Mode Foundation', () => {
  it('selects local or hosted mode explicitly and rejects unsupported modes without fallback', () => {
    expect(parseRuntimeMode(undefined)).toBe('local');
    expect(parseRuntimeMode('local')).toBe('local');
    expect(parseRuntimeMode('hosted')).toBe('hosted');
    expect(() => parseRuntimeMode('hybrid')).toThrow(UnsupportedRuntimeModeError);

    expect(() =>
      createRuntime({
        mode: 'edge' as unknown as 'local',
        projectId: 'proj-1',
      }),
    ).toThrow(UnsupportedRuntimeModeError);
  });

  it('validates local and hosted configurations and rejects insecure or malformed configs', () => {
    const validLocal = parseRuntimeConfig({
      mode: 'local',
      projectId: 'proj-local',
      generatedProjectDir: './generated-mcp',
    });
    expect(validLocal.mode).toBe('local');
    expect(validLocal.transport).toBe('stdio');

    const validHosted = parseRuntimeConfig({
      mode: 'hosted',
      projectId: 'proj-hosted',
      transport: 'streamable_http',
      auth: {
        type: 'bearer_env',
        tokenEnvVar: 'CODEFORGE_HOSTED_TOKEN',
        tenantId: 'tenant_abc',
      },
      hosted: {
        endpointUrl: 'https://runtime.codeforge.example/mcp',
        allowSourceUpload: false,
        verifyTls: true,
      },
    });
    expect(validHosted.mode).toBe('hosted');
    expect(validHosted.hosted.allowSourceUpload).toBe(false);

    // Missing hosted endpoint
    expect(() =>
      parseRuntimeConfig({
        mode: 'hosted',
        projectId: 'proj-hosted',
        auth: { type: 'bearer_env', tokenEnvVar: 'TOKEN_ENV', tenantId: 't1' },
      }),
    ).toThrow(RuntimeConfigError);

    // Insecure http:// non-localhost endpoint
    expect(() =>
      parseRuntimeConfig({
        mode: 'hosted',
        projectId: 'proj-hosted',
        auth: { type: 'bearer_env', tokenEnvVar: 'TOKEN_ENV', tenantId: 't1' },
        hosted: { endpointUrl: 'http://runtime.example.com/mcp' },
      }),
    ).toThrow(RuntimeConfigError);

    // Invalid protocol (ftp://)
    expect(() =>
      parseRuntimeConfig({
        mode: 'hosted',
        projectId: 'proj-hosted',
        auth: { type: 'bearer_env', tokenEnvVar: 'TOKEN_ENV', tenantId: 't1' },
        hosted: { endpointUrl: 'ftp://runtime.example.com/mcp' },
      }),
    ).toThrow(RuntimeConfigError);

    // Path traversal in local generatedProjectDir
    expect(() =>
      parseRuntimeConfig({
        mode: 'local',
        projectId: 'proj-local',
        generatedProjectDir: '../outside',
      }),
    ).toThrow(RuntimeConfigError);
  });

  it('rejects literal secrets in configuration and redacts secrets from diagnostics', () => {
    const secret = 'sk-secret-runtime-123456789012';
    expect(() =>
      parseRuntimeConfig({
        mode: 'local',
        projectId: secret,
        generatedProjectDir: './out',
      }),
    ).toThrow(RuntimeConfigError);

    const scrubbed = redactRuntimeText(`Failed with Bearer ${secret} and ${secret}`);
    expect(scrubbed).not.toContain(secret);
    expect(scrubbed).toContain('[REDACTED]');

    const safeCfg = parseRuntimeConfig({
      mode: 'hosted',
      projectId: 'proj-1',
      auth: { type: 'bearer_env', tokenEnvVar: 'CF_TOKEN', tenantId: 'tenant-1' },
      hosted: { endpointUrl: 'https://runtime.codeforge.example' },
    });
    const summary = formatSafeRuntimeConfigSummary(safeCfg);
    expect(JSON.stringify(summary)).toContain('CF_TOKEN');
  });

  it('enforces lifecycle state transitions, graceful shutdown, and AbortSignal cancellation for local and hosted runtimes', async () => {
    const temp = await createTempProject('cf-rt-local-');
    try {
      await temp.writeFile('package.json', '{"name":"gen-mcp","dependencies":{}}');
      await temp.writeFile('src/server.ts', '// entry');
      await temp.writeFile('dist/server.js', 'setInterval(() => {}, 1000);');
      await temp.writeFile('node_modules/@modelcontextprotocol/server/package.json', '{}');
      await temp.writeFile('node_modules/ajv/package.json', '{}');

      const localRt = createRuntime({
        mode: 'local',
        projectId: 'proj-local',
        generatedProjectDir: temp.rootDir,
      });
      expect(localRt).toBeInstanceOf(LocalRuntimeInterface);
      expect(localRt.state).toBe('created');

      // Cannot start before validate
      await expect(localRt.start()).rejects.toThrow(RuntimeLifecycleError);

      await localRt.initialize();
      expect(localRt.state).toBe('initialized');

      const val = await localRt.validate();
      expect(val.valid).toBe(true);
      expect(localRt.state).toBe('validated');

      const startRes = await localRt.start();
      expect(startRes.state).toBe('running');
      expect(startRes.foundationOnly).toBe(false);

      const health = await localRt.healthCheck();
      expect(health.status).toBe('healthy');

      await localRt.stop('test shutdown');
      expect(localRt.state).toBe('stopped');

      await localRt.dispose();
      expect(localRt.state).toBe('disposed');

      // AbortSignal cancellation
      const aborted = new AbortController();
      aborted.abort();
      const hostedRt = createRuntime({
        mode: 'hosted',
        projectId: 'proj-hosted',
        transport: 'streamable_http',
        auth: { type: 'bearer_env', tokenEnvVar: 'CF_TOKEN', tenantId: 't-1' },
        hosted: { endpointUrl: 'https://runtime.codeforge.example' },
      });
      expect(hostedRt).toBeInstanceOf(HostedRuntimeInterface);
      await expect(hostedRt.initialize(aborted.signal)).rejects.toThrow(RuntimeLifecycleError);
    } finally {
      await temp.cleanup();
    }
  });

  it('supports codeforge serve, runtime info, and runtime health CLI commands without breaking existing CLI', async () => {
    const temp = await createTempProject('cf-rt-cli-');
    try {
      await temp.writeFile('package.json', '{"name":"gen-mcp","dependencies":{}}');
      await temp.writeFile('src/server.ts', '// entry');
      await temp.writeFile('dist/server.js', 'setInterval(() => {}, 1000);');
      await temp.writeFile('node_modules/@modelcontextprotocol/server/package.json', '{}');
      await temp.writeFile('node_modules/ajv/package.json', '{}');

      const { stdout: serveOut } = await execFileAsync('node', [
        CLI_BIN,
        'serve',
        '--mode',
        'local',
        '--path',
        temp.rootDir,
        '--dry-run',
        '--output',
        'json',
      ]);
      const serveJson = JSON.parse(serveOut) as { dryRun: boolean; info: { mode: string } };
      expect(serveJson.dryRun).toBe(true);
      expect(serveJson.info.mode).toBe('local');

      const { stdout: infoOut } = await execFileAsync('node', [
        CLI_BIN,
        'runtime',
        'info',
        '--mode',
        'hosted',
        '--endpoint',
        'https://runtime.codeforge.example',
        '--tenant',
        'tenant-1',
        '--token-env',
        'CF_TOKEN',
        '--output',
        'json',
      ]);
      const infoJson = JSON.parse(infoOut) as {
        mode: string;
        capabilities: { requiresCloudAccount: boolean; uploadsSourceCodeByDefault: boolean };
      };
      expect(infoJson.mode).toBe('hosted');
      expect(infoJson.capabilities.requiresCloudAccount).toBe(true);
      expect(infoJson.capabilities.uploadsSourceCodeByDefault).toBe(false);

      const { stdout: healthOut } = await execFileAsync('node', [
        CLI_BIN,
        'runtime',
        'health',
        '--mode',
        'local',
        '--path',
        temp.rootDir,
        '--output',
        'json',
      ]);
      const healthJson = JSON.parse(healthOut) as { mode: string; state: string };
      expect(healthJson.mode).toBe('local');
      expect(healthJson.state).toBe('validated');

      await expect(
        execFileAsync('node', [CLI_BIN, 'serve', '--mode', 'unsupported-mode']),
      ).rejects.toThrow();
    } finally {
      await temp.cleanup();
    }
  });
});
