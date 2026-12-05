import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { generateMcpProject } from '@codeforge/core';
import { buildMcpClientConfigSnippets } from '@codeforge/mcp-generator';

const execFileAsync = promisify(execFile);

class StdioJsonRpcClient {
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (msg: Record<string, unknown>) => void; reject: (err: Error) => void }
  >();

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx = this.buffer.indexOf('\n');
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (line.length > 0) {
          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
              const handler = this.pending.get(msg.id)!;
              this.pending.delete(msg.id);
              handler.resolve(msg);
            }
          } catch {
            // Ignore non-JSON diagnostic lines
          }
        }
        idx = this.buffer.indexOf('\n');
      }
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for MCP response to "${method}"`));
      }, 10_000);

      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });

      this.child.stdin.write(`${payload}\n`);
    });
  }

  notify(method: string, params: Record<string, unknown> = {}): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }
}

describe('Milestone 6 — Generated MCP Client Config & Real Stdio Runtime E2E', () => {
  it('produces valid, secret-free Claude Desktop & Cursor JSON snippets for Windows/macOS/Linux', () => {
    const winSnippets = buildMcpClientConfigSnippets({
      serverName: 'demo-server',
      entrypointPath: 'C:\\Users\\dev\\demo-server\\dist\\server.js',
      includeHttpEnv: true,
      includeAuthPlaceholder: true,
    });
    const parsedWin = JSON.parse(winSnippets.claudeDesktopJson) as {
      mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
    };
    expect(parsedWin.mcpServers['demo-server']?.command).toBe('node');
    expect(parsedWin.mcpServers['demo-server']?.args).toEqual([
      'C:\\Users\\dev\\demo-server\\dist\\server.js',
    ]);
    expect(parsedWin.mcpServers['demo-server']?.env.CODEFORGE_API_TOKEN).toBe('${CODEFORGE_API_TOKEN}');

    const posixSnippets = buildMcpClientConfigSnippets({
      serverName: 'demo-server',
      entrypointPath: '/opt/servers/demo/dist/server.js',
    });
    const parsedCursor = JSON.parse(posixSnippets.cursorStdioJson) as {
      mcpServers: Record<string, { args: string[] }>;
    };
    expect(parsedCursor.mcpServers['demo-server']?.args).toEqual([
      '/opt/servers/demo/dist/server.js',
    ]);
    expect(posixSnippets.hostedHttpJson).toContain('Bearer ${CODEFORGE_MCP_TOKEN}');
    expect(posixSnippets.claudeDesktopJson).not.toMatch(/sk-[A-Za-z0-9]{10,}/);
  });

  it('generates, compiles, spawns over stdio, and invokes tools on a real TypeScript MCP server', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'cf-m6-runtime-'));
    const mockApi = createServer((req, res) => {
      if (req.method === 'GET' && req.url?.startsWith('/api/users')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([{ id: 'u1', name: 'Alice' }]));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });

    await new Promise<void>((resolve) => mockApi.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockApi.address() as { port: number };
    const apiBaseUrl = `http://127.0.0.1:${addr.port}`;

    let child: ChildProcessWithoutNullStreams | undefined;
    try {
      const genRes = await generateMcpProject({
        projectRoot: 'examples/typescript-project',
        outputDir: tmpOut,
        force: true,
      });
      expect(genRes.approvedToolsCount).toBeGreaterThanOrEqual(2);

      // Verify generated README.md contains valid Claude Desktop & Cursor JSON blocks
      const readme = await readFile(path.join(tmpOut, 'README.md'), 'utf8');
      expect(readme).toContain('Claude Desktop');
      expect(readme).toContain('Cursor');
      expect(readme).toContain('Hosted HTTP Mode');
      const jsonMatches = [...readme.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)];
      expect(jsonMatches.length).toBeGreaterThanOrEqual(3);
      for (const m of jsonMatches) {
        expect(() => JSON.parse(m[1]!)).not.toThrow();
      }

      // Install dependencies from local pnpm store (prefer-offline) and compile generated TypeScript server
      const pnpmCmd = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
      await execFileAsync(pnpmCmd, ['install', '--prefer-offline'], {
        cwd: tmpOut,
        shell: process.platform === 'win32',
      });
      const tscBin = path.join(
        tmpOut,
        'node_modules',
        '.bin',
        process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
      );
      await execFileAsync(tscBin, [], {
        cwd: tmpOut,
        shell: process.platform === 'win32',
      });

      // Spawn the real compiled MCP server over stdio
      child = spawn(process.execPath, [path.join(tmpOut, 'dist', 'server.js')], {
        cwd: tmpOut,
        env: {
          ...process.env,
          CODEFORGE_API_BASE_URL: apiBaseUrl,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const rpc = new StdioJsonRpcClient(child);

      // 1. initialize
      const initRes = await rpc.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'codeforge-runtime-e2e', version: '1.0.0' },
      });
      const initResult = initRes.result as {
        serverInfo?: { name?: string };
        capabilities?: { tools?: unknown };
      };
      expect(initResult?.serverInfo?.name).toContain('mcp-server');
      expect(initResult?.capabilities?.tools).toBeDefined();

      rpc.notify('notifications/initialized');

      // 2. tools/list
      const listRes = await rpc.request('tools/list');
      const tools = ((listRes.result as { tools?: Array<{ name: string }> })?.tools ?? []).map(
        (t) => t.name,
      );
      expect(tools).toContain('users_controller_list_users');

      // 3. tools/call valid invocation -> hits local mock HTTP server
      const callRes = await rpc.request('tools/call', {
        name: 'users_controller_list_users',
        arguments: {},
      });
      const callText = JSON.stringify(callRes.result ?? {});
      expect(callText).toContain('Alice');

      // 4. tools/call invalid arguments -> validation error
      const invalidRes = await rpc.request('tools/call', {
        name: 'users_controller_create_user',
        arguments: { unexpectedField: 123 },
      });
      expect(invalidRes.error !== undefined || (invalidRes.result as { isError?: boolean })?.isError).toBe(
        true,
      );
    } finally {
      if (child && !child.killed) {
        const exitPromise = new Promise<void>((resolve) => {
          child!.once('close', () => resolve());
          setTimeout(() => {
            try {
              child!.kill('SIGKILL');
            } catch {
              // Ignore
            }
            resolve();
          }, 2000);
        });
        child.stdin.end();
        child.kill('SIGTERM');
        await exitPromise;
      }
      await new Promise<void>((resolve) => mockApi.close(() => resolve()));
      await rm(tmpOut, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
