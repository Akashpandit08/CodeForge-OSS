import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { scanProject } from '@codeforge/core';
import {
  buildToolBlueprints,
  emitTypeScriptMcpProject,
  validateGeneratedMcpProject,
  writeGeneratedMcpProject,
} from '@codeforge/mcp-generator';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);

interface MockChildProcess extends EventEmitter {
  stdin: PassThrough;
  stdout: PassThrough;
  stderr: PassThrough;
  killedSignal?: string;
  kill: (signal?: string) => boolean;
}

function createMockChild(
  behavior: (stdinText: string, child: MockChildProcess) => void,
): MockChildProcess {
  const child = new EventEmitter() as MockChildProcess;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = (signal = 'SIGTERM') => {
    child.killedSignal = signal;
    return true;
  };

  const chunks: Buffer[] = [];
  child.stdin.on('data', (c: Buffer) => chunks.push(c));
  child.stdin.on('end', () => {
    const stdinText = Buffer.concat(chunks).toString('utf8');
    queueMicrotask(() => behavior(stdinText, child));
  });

  return child;
}

describe('Phase 4 – Milestone 3: Python Bridge & Runtime Security', () => {
  it('generates, validates, compiles (tsc), and tests Python bridge + runtime security middleware offline', async () => {
    const tmpSrc = await createTempProject('codeforge-p4m3-src-');
    const tmpOut = await createTempProject('codeforge-p4m3-out-');
    try {
      await tmpSrc.writeFile(
        'app/calc.py',
        `def add_tax(price: float, rate: float = 0.1) -> float:
    """Add tax to price."""
    return price * (1.0 + rate)
`,
      );
      const scan = await scanProject({ projectRoot: tmpSrc.rootDir, saveManifest: false });
      const bpResult = buildToolBlueprints(scan.manifest);
      const addTaxBp = bpResult.blueprints.find((b) => b.toolName === 'add_tax')!;
      expect(addTaxBp.adapterType).toBe('python_subprocess');

      // 1. Omitting pythonTargetModules skips tool rather than guessing
      const skippedProj = emitTypeScriptMcpProject(bpResult);
      expect(skippedProj.registeredTools).toHaveLength(0);
      expect(skippedProj.skippedTools.some((s) => s.toolName === 'add_tax')).toBe(true);

      // 2. Explicit pythonTargetModules emits bridge files and compiles with tsc
      const project = emitTypeScriptMcpProject(bpResult, {
        pythonTargetModules: { [addTaxBp.sourceFunctionId]: 'app.calc' },
      });
      const validation = validateGeneratedMcpProject(project);
      expect(validation.errors).toEqual([]);
      expect(validation.valid).toBe(true);
      expect(project.files.some((f) => f.path === 'python/codeforge_bridge.py')).toBe(true);
      expect(
        project.files.some((f) => f.path === 'src/adapters/python-bridge-adapter.ts'),
      ).toBe(true);

      await writeGeneratedMcpProject(tmpOut.rootDir, project);
      const nmDir = path.join(tmpOut.rootDir, 'node_modules');
      await fs.mkdir(nmDir, { recursive: true });
      await fs.symlink(
        path.resolve('packages/mcp-generator/node_modules/@modelcontextprotocol'),
        path.join(nmDir, '@modelcontextprotocol'),
        'junction',
      );
      await fs.symlink(
        path.resolve('packages/mcp-generator/node_modules/ajv'),
        path.join(nmDir, 'ajv'),
        'junction',
      );
      await fs.symlink(
        path.resolve('node_modules/@types'),
        path.join(nmDir, '@types'),
        'junction',
      );

      const tscBin = path.resolve('node_modules/typescript/bin/tsc');
      await execFileAsync(process.execPath, [tscBin, '-p', path.join(tmpOut.rootDir, 'tsconfig.json')]);

      const bridgeMod = (await import(
        pathToFileURL(path.join(tmpOut.rootDir, 'dist/adapters/python-bridge-adapter.js')).href
      )) as {
        PythonBridgeAdapter: new (cfg: {
          timeoutMs?: number;
          spawnFn?: (...args: unknown[]) => unknown;
        }) => {
          invoke: (
            desc: { functionId: string; modulePath: string; functionName: string },
            args: Record<string, unknown>,
          ) => Promise<string>;
        };
      };

      // A. Valid JSON contract
      let capturedReq = '';
      const okAdapter = new bridgeMod.PythonBridgeAdapter({
        spawnFn: () =>
          createMockChild((stdin, child) => {
            capturedReq = stdin;
            child.stdout.write(JSON.stringify({ ok: true, result: 110 }));
            child.emit('close', 0, null);
          }),
      });
      const okOut = await okAdapter.invoke(
        { functionId: addTaxBp.sourceFunctionId, modulePath: 'app.calc', functionName: 'add_tax' },
        { price: 100, rate: 0.1 },
      );
      expect(okOut).toBe('110');
      expect(JSON.parse(capturedReq)).toMatchObject({
        modulePath: 'app.calc',
        functionName: 'add_tax',
        args: { price: 100, rate: 0.1 },
      });

      // B. Invalid modulePath & functionName rejected before spawn
      await expect(
        okAdapter.invoke(
          { functionId: '1', modulePath: '../evil', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/Invalid Python module path/);
      await expect(
        okAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'eval(1)' },
          {},
        ),
      ).rejects.toThrow(/Invalid Python function name/);

      // C. Invalid JSON output
      const badJsonAdapter = new bridgeMod.PythonBridgeAdapter({
        spawnFn: () =>
          createMockChild((_stdin, child) => {
            child.stdout.write('not-json');
            child.emit('close', 0, null);
          }),
      });
      await expect(
        badJsonAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/invalid JSON/);

      // D. Process crash (error event)
      const crashAdapter = new bridgeMod.PythonBridgeAdapter({
        spawnFn: () =>
          createMockChild((_stdin, child) => {
            child.emit('error', new Error('ENOENT sk-secret-123456789012'));
          }),
      });
      await expect(
        crashAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/\[REDACTED\]/);

      // E. Non-zero exit with secret in stderr redacted
      const exitErrAdapter = new bridgeMod.PythonBridgeAdapter({
        spawnFn: () =>
          createMockChild((_stdin, child) => {
            child.stderr.write('Failure with token sk-ant-secret999999999999');
            child.emit('close', 1, null);
          }),
      });
      await expect(
        exitErrAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/exited with code 1.*\[REDACTED\]/);

      // F. Timeout kills child
      let killed = false;
      const timeoutAdapter = new bridgeMod.PythonBridgeAdapter({
        timeoutMs: 30,
        spawnFn: () => {
          const child = createMockChild(() => {
            // Never close
          });
          child.kill = () => {
            killed = true;
            return true;
          };
          return child;
        },
      });
      await expect(
        timeoutAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/timed out/i);
      expect(killed).toBe(true);

      // G. Stdout size limit kills child
      const bigOutAdapter = new bridgeMod.PythonBridgeAdapter({
        spawnFn: () =>
          createMockChild((_stdin, child) => {
            child.stdout.write(Buffer.alloc(1_048_577, 'a'));
          }),
      });
      await expect(
        bigOutAdapter.invoke(
          { functionId: '1', modulePath: 'app.calc', functionName: 'add_tax' },
          {},
        ),
      ).rejects.toThrow(/stdout exceeded/);

      // H. Runtime security middleware blocks critical/unapproved tools & emits sanitized audit events
      const mwMod = (await import(
        pathToFileURL(path.join(tmpOut.rootDir, 'dist/security/runtime-middleware.js')).href
      )) as {
        executeWithSecurityMiddleware: (
          ctx: {
            toolName: string;
            adapterType: string;
            riskLevel: string;
            authRequired: boolean;
            isApproved: boolean;
            onAudit?: (e: { status: string; toolName: string }) => void;
          },
          validate: () => { valid: true; data: Record<string, unknown> } | { valid: false; errors: string[] },
          exec: (args: Record<string, unknown>) => Promise<string>,
        ) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
      };

      const auditEvents: Array<{ status: string; toolName: string }> = [];
      let executed = false;
      const blockedRes = await mwMod.executeWithSecurityMiddleware(
        {
          toolName: 'critical_tool',
          adapterType: 'python_subprocess',
          riskLevel: 'critical',
          authRequired: false,
          isApproved: false,
          onAudit: (e) => auditEvents.push(e),
        },
        () => ({ valid: true, data: {} }),
        async () => {
          executed = true;
          return 'should-not-run';
        },
      );
      expect(executed).toBe(false);
      expect(blockedRes.isError).toBe(true);
      expect(auditEvents[0]?.status).toBe('denied');
    } finally {
      await tmpSrc.cleanup();
      await tmpOut.cleanup();
    }
  });
});
