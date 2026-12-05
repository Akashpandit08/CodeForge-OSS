import { execFile } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { generateMcpProject } from '@codeforge/core';
import {
  type CodeForgeMcpClient,
  ConnectionError,
  McpClientError,
  TimeoutError,
  ToolExecutionError,
  ToolNotFoundError,
  ValidationError,
  connectMcpClient,
  type McpClientConnectConfig,
} from '@codeforge/mcp-client';

const execFileAsync = promisify(execFile);

interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

interface MockHttpMcpServer {
  url: string;
  receivedHeaders: Array<Record<string, string | string[] | undefined>>;
  listToolsCalls: number;
  toolCallCount: number;
  close: () => Promise<void>;
}

async function readJsonBody(req: IncomingMessage): Promise<JsonRpcRequest> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return JSON.parse(raw) as JsonRpcRequest;
}

async function startMockStreamableHttpServer(options?: {
  slowToolDelayMs?: number;
  failNextToolCall?: boolean;
}): Promise<MockHttpMcpServer> {
  const receivedHeaders: Array<Record<string, string | string[] | undefined>> = [];
  let listToolsCalls = 0;
  let toolCallCount = 0;
  let failTool = options?.failNextToolCall ?? false;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    receivedHeaders.push({ ...req.headers });

    if (req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET') {
      res.writeHead(405, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'SSE stream not required for unit mock' }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }

    const body = await readJsonBody(req);

    if (body.method === 'notifications/initialized' || body.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }

    const sendResult = (result: unknown) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'test-session-1',
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
    };

    if (body.method === 'initialize') {
      sendResult({
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-http-mcp', version: '1.0.0' },
      });
      return;
    }

    if (body.method === 'tools/list') {
      listToolsCalls += 1;
      sendResult({
        tools: [
          {
            name: 'echo',
            description: 'Echoes a message and observed user token header',
            inputSchema: {
              type: 'object',
              properties: {
                message: { type: 'string', minLength: 1 },
                delayMs: { type: 'number' },
              },
              required: ['message'],
              additionalProperties: false,
            },
            outputSchema: {
              type: 'object',
              properties: {
                echoed: { type: 'string' },
                userToken: { type: 'string' },
              },
              required: ['echoed'],
            },
          },
          {
            name: 'failing_tool',
            description: 'Returns an MCP tool execution error',
            inputSchema: {
              type: 'object',
              properties: {},
              additionalProperties: false,
            },
          },
          {
            name: 'slow_tool',
            description: 'Delays before responding',
            inputSchema: {
              type: 'object',
              properties: {},
              additionalProperties: false,
            },
          },
          {
            name: 'hidden_admin_tool',
            description: 'Not in allowlist',
            inputSchema: {
              type: 'object',
              properties: {},
              additionalProperties: false,
            },
          },
        ],
      });
      return;
    }

    if (body.method === 'tools/call') {
      toolCallCount += 1;
      const toolName = String(body.params?.name ?? '');
      const toolArgs = (body.params?.arguments ?? {}) as Record<string, unknown>;

      if (failTool) {
        failTool = false;
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Internal server error' }));
        return;
      }

      if (toolName === 'echo') {
        const delayMs = typeof toolArgs.delayMs === 'number' ? toolArgs.delayMs : 0;
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
        const msg = String(toolArgs.message ?? '');
        const userToken = typeof req.headers['x-user-token'] === 'string'
          ? req.headers['x-user-token']
          : '';
        sendResult({
          content: [{ type: 'text', text: msg }],
          structuredContent: { echoed: msg, userToken },
          isError: false,
        });
        return;
      }

      if (toolName === 'failing_tool') {
        sendResult({
          content: [{ type: 'text', text: 'Upstream database unavailable' }],
          isError: true,
        });
        return;
      }

      if (toolName === 'slow_tool') {
        await new Promise((resolve) => setTimeout(resolve, options?.slowToolDelayMs ?? 1500));
        sendResult({
          content: [{ type: 'text', text: 'done' }],
          isError: false,
        });
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        }),
      );
      return;
    }

    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: body.id,
        error: { code: -32601, message: `Method not found: ${body.method}` },
      }),
    );
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock MCP HTTP server');
  }

  return {
    url: `http://127.0.0.1:${addr.port}/mcp`,
    receivedHeaders,
    get listToolsCalls() {
      return listToolsCalls;
    },
    get toolCallCount() {
      return toolCallCount;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('@codeforge/mcp-client', () => {
  it('caches listTools and bypasses cache on refreshTools', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      expect(client.isConnected).toBe(true);

      const tools1 = await client.listTools();
      const echoTool = tools1.find((t) => t.name === 'echo');
      expect(echoTool?.description).toBe('Echoes a message and observed user token header');
      expect(echoTool?.inputSchema).toMatchObject({ type: 'object' });
      expect(echoTool?.outputSchema).toMatchObject({ type: 'object' });
      expect(mock.listToolsCalls).toBe(1);

      const tools2 = await client.listTools();
      expect(tools2).toHaveLength(tools1.length);
      expect(mock.listToolsCalls).toBe(1);

      await client.refreshTools();
      expect(mock.listToolsCalls).toBe(2);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('forwards base and per-call headers over streamable_http', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
        headers: { Authorization: 'Bearer base-token-secret' },
      });

      const result = await client.callTool(
        'echo',
        { message: 'hello world' },
        { headers: { 'x-tenant-token': 'tenant-secret-123' } },
      );
      expect(result.structuredContent).toMatchObject({ echoed: 'hello world' });
      expect(result.content[0]).toEqual({ type: 'text', text: 'hello world' });

      const matching = mock.receivedHeaders.find(
        (h) => h['x-tenant-token'] === 'tenant-secret-123',
      );
      expect(matching).toBeDefined();
      expect(matching?.authorization).toBe('Bearer base-token-secret');
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('isolates per-call headers across 24 parallel callTool calls on the same client', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });
      await client.listTools();

      const totalCalls = 24;
      const results = await Promise.all(
        Array.from({ length: totalCalls }, (_, idx) => {
          const user = idx % 2 === 0 ? 'userA' : 'userB';
          const expectedToken = `${user}-token-${idx}`;
          const expectedMsg = `msg-${idx}-${user}`;
          const delayMs = ((totalCalls - idx) % 5) * 10;
          return client!
            .callTool(
              'echo',
              { message: expectedMsg, delayMs },
              { headers: { 'x-user-token': expectedToken } },
            )
            .then((res) => ({ res, expectedToken, expectedMsg }));
        }),
      );

      for (const { res, expectedToken, expectedMsg } of results) {
        expect(res.structuredContent).toEqual({
          echoed: expectedMsg,
          userToken: expectedToken,
        });
      }
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('rejects unknown tools with ToolNotFoundError before calling transport', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      await expect(client.callTool('does_not_exist', {})).rejects.toThrowError(ToolNotFoundError);
      expect(mock.toolCallCount).toBe(0);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('enforces allowedTools allowlist in listTools and callTool', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
        allowedTools: ['echo', 'failing_tool'],
      });

      const visibleTools = await client.listTools();
      expect(visibleTools.map((t) => t.name)).toEqual(['echo', 'failing_tool']);

      await expect(client.callTool('hidden_admin_tool', {})).rejects.toThrowError(
        ToolNotFoundError,
      );
      expect(mock.toolCallCount).toBe(0);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('validates arguments with Ajv before sending and throws ValidationError', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      let validationErr: unknown;
      try {
        await client.callTool('echo', { message: '' });
      } catch (err) {
        validationErr = err;
      }

      expect(validationErr).toBeInstanceOf(ValidationError);
      expect((validationErr as ValidationError).correlationId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-/i,
      );
      expect((validationErr as ValidationError).validationErrors.length).toBeGreaterThan(0);
      expect(mock.toolCallCount).toBe(0);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('throws ToolExecutionError with correlationId when tool returns isError: true', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      let execErr: unknown;
      try {
        await client.callTool('failing_tool', {});
      } catch (err) {
        execErr = err;
      }

      expect(execErr).toBeInstanceOf(ToolExecutionError);
      expect((execErr as ToolExecutionError).toolName).toBe('failing_tool');
      expect((execErr as ToolExecutionError).message).toContain('Upstream database unavailable');
      expect((execErr as ToolExecutionError).correlationId).toBeTruthy();
      expect(mock.toolCallCount).toBe(1);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('does not retry callTool when transport fails', async () => {
    const mock = await startMockStreamableHttpServer({ failNextToolCall: true });
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      await expect(client.callTool('echo', { message: 'once' })).rejects.toBeInstanceOf(
        McpClientError,
      );
      expect(mock.toolCallCount).toBe(1);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('throws TimeoutError with outcome "unknown" when callTool times out after dispatch', async () => {
    const mock = await startMockStreamableHttpServer({ slowToolDelayMs: 2000 });
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });

      let caught: unknown;
      try {
        await client.callTool('slow_tool', {}, { timeoutMs: 80 });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TimeoutError);
      expect((caught as TimeoutError).outcome).toBe('unknown');
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('throws TimeoutError with outcome "unknown" when aborted in flight and sends cancellation over stdio', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'codeforge-mcp-cancel-'));
    const serverScript = path.join(tmpDir, 'cancel-server.mjs');
    const cancelLog = path.join(tmpDir, 'cancelled.log');

    await writeFile(
      serverScript,
      `import { appendFileSync } from 'node:fs';
import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'cancel-test', version: '1.0.0' },
      },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: 'slow_op',
          description: 'Slow op',
          inputSchema: { type: 'object', properties: {} },
        }],
      },
    }) + '\\n');
  } else if (msg.method === 'notifications/cancelled') {
    appendFileSync(${JSON.stringify(cancelLog)}, JSON.stringify(msg) + '\\n');
  }
});
`,
      'utf8',
    );

    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'stdio',
        command: process.execPath,
        args: [serverScript],
      });

      const ac = new AbortController();
      setTimeout(() => ac.abort(new Error('user cancelled')), 60);

      let caught: unknown;
      try {
        await client.callTool('slow_op', {}, { signal: ac.signal, timeoutMs: 5000 });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TimeoutError);
      expect((caught as TimeoutError).outcome).toBe('unknown');

      // Allow stdio flush of notifications/cancelled
      await new Promise((resolve) => setTimeout(resolve, 100));
      const logContent = await readFile(cancelLog, 'utf8');
      expect(logContent).toContain('notifications/cancelled');
    } finally {
      await client?.close();
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('throws TimeoutError with outcome "not_sent" when aborted before dispatch', async () => {
    const mock = await startMockStreamableHttpServer();
    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'streamable_http',
        url: mock.url,
      });
      await client.listTools();

      const ac = new AbortController();
      ac.abort(new Error('already aborted'));

      let caught: unknown;
      try {
        await client.callTool('echo', { message: 'never sent' }, { signal: ac.signal });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(TimeoutError);
      expect((caught as TimeoutError).outcome).toBe('not_sent');
      expect(mock.toolCallCount).toBe(0);
    } finally {
      await client?.close();
      await mock.close();
    }
  });

  it('retries connect up to 2 times on transient failure', async () => {
    let attempts = 0;
    const flakyServer = createServer((_req, res) => {
      attempts += 1;
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('temporary failure');
    });
    await new Promise<void>((resolve) => flakyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = flakyServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      await expect(
        connectMcpClient({
          transport: 'streamable_http',
          url: `http://127.0.0.1:${port}/mcp`,
          connectRetryDelayMs: 10,
        }),
      ).rejects.toBeInstanceOf(ConnectionError);

      expect(attempts).toBeGreaterThanOrEqual(3);
    } finally {
      await new Promise<void>((resolve) => flakyServer.close(() => resolve()));
    }
  });

  it('redacts header secrets in ConnectionError messages', async () => {
    const secretToken = 'super-secret-bearer-token-999';
    const flakyServer = createServer((_req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(`Rejected token ${secretToken}`);
    });
    await new Promise<void>((resolve) => flakyServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = flakyServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const config: McpClientConnectConfig = {
        transport: 'streamable_http',
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${secretToken}` },
        maxConnectRetries: 0,
      };

      let caught: unknown;
      try {
        await connectMcpClient(config);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ConnectionError);
      expect((caught as ConnectionError).correlationId).toBeTruthy();
      expect((caught as ConnectionError).message).not.toContain(secretToken);
    } finally {
      await new Promise<void>((resolve) => flakyServer.close(() => resolve()));
    }
  });

  it('kills spawned stdio child process before retrying failed connect attempts with no leftover processes', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'codeforge-mcp-stdio-cleanup-'));
    const pidFile = path.join(tmpDir, 'pids.log');
    const hangingServer = path.join(tmpDir, 'hanging-server.mjs');

    await writeFile(
      hangingServer,
      `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(pidFile)}, String(process.pid) + '\\n');
setInterval(() => {}, 1000);
`,
      'utf8',
    );

    try {
      await expect(
        connectMcpClient({
          transport: 'stdio',
          command: process.execPath,
          args: [hangingServer],
          defaultTimeoutMs: 150,
          maxConnectRetries: 2,
          connectRetryDelayMs: 20,
        }),
      ).rejects.toBeInstanceOf(ConnectionError);

      const pidLines = (await readFile(pidFile, 'utf8'))
        .trim()
        .split(/\r?\n/)
        .map((line) => Number(line.trim()))
        .filter((pid) => Number.isFinite(pid) && pid > 0);

      expect(pidLines).toHaveLength(3);

      for (const pid of pidLines) {
        let alive = true;
        try {
          process.kill(pid, 0);
        } catch {
          alive = false;
        }
        expect(alive).toBe(false);
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('isolates stdio child environment to safe defaults plus configured env without leaking parent secrets', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'codeforge-mcp-stdio-env-'));
    const envServer = path.join(tmpDir, 'env-server.mjs');

    await writeFile(
      envServer,
      `import readline from 'node:readline';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'env-test', version: '1.0.0' },
      },
    }) + '\\n');
  } else if (msg.method === 'tools/list') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        tools: [{
          name: 'inspect_env',
          description: 'Returns child env snapshot',
          inputSchema: { type: 'object', properties: {} },
        }],
      },
    }) + '\\n');
  } else if (msg.method === 'tools/call') {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(process.env) }],
        isError: false,
      },
    }) + '\\n');
  }
});
`,
      'utf8',
    );

    const prevSecret = process.env.CODEFORGE_PARENT_SECRET_TEST;
    process.env.CODEFORGE_PARENT_SECRET_TEST = 'super-secret-parent-env-value';

    let client: CodeForgeMcpClient | undefined;
    try {
      client = await connectMcpClient({
        transport: 'stdio',
        command: process.execPath,
        args: [envServer],
        env: {
          CODEFORGE_EXPLICIT_CHILD_ENV: 'allowed-explicit-value',
        },
      });

      const res = await client.callTool('inspect_env', {});
      const childEnvText = (res.content[0] as { text?: string })?.text ?? '{}';
      const childEnv = JSON.parse(childEnvText) as Record<string, string | undefined>;

      expect(childEnv.CODEFORGE_EXPLICIT_CHILD_ENV).toBe('allowed-explicit-value');
      expect(childEnv.CODEFORGE_PARENT_SECRET_TEST).toBeUndefined();
    } finally {
      if (prevSecret === undefined) {
        delete process.env.CODEFORGE_PARENT_SECRET_TEST;
      } else {
        process.env.CODEFORGE_PARENT_SECRET_TEST = prevSecret;
      }
      await client?.close();
      await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('connects over stdio to a generated CodeForge MCP server and invokes a real tool', async () => {
    const tmpOut = await mkdtemp(path.join(os.tmpdir(), 'codeforge-mcp-client-e2e-'));
    const fixtureProject = path.resolve(process.cwd(), 'examples', 'typescript-project');

    const mockApi = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.method === 'GET' && (req.url?.startsWith('/api/users') || req.url?.startsWith('/users'))) {
        res.end(JSON.stringify([{ id: '1', name: 'Alice' }]));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: 'not found' }));
    });

    await new Promise<void>((resolve) => mockApi.listen(0, '127.0.0.1', () => resolve()));
    const address = mockApi.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind mock API server');
    }
    const apiBaseUrl = `http://127.0.0.1:${address.port}`;

    let client: CodeForgeMcpClient | undefined;
    try {
      await generateMcpProject({
        projectRoot: fixtureProject,
        outputDir: tmpOut,
        mode: 'all-endpoints',
        allowNetworkUpload: false,
        force: true,
      });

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

      client = await connectMcpClient({
        transport: 'stdio',
        command: process.execPath,
        args: [path.join(tmpOut, 'dist', 'server.js')],
        cwd: tmpOut,
        env: {
          CODEFORGE_API_BASE_URL: apiBaseUrl,
        },
      });

      const tools = await client.listTools();
      expect(tools.map((t) => t.name)).toContain('users_controller_list_users');

      const result = await client.callTool('users_controller_list_users', {});
      expect(JSON.stringify(result.content)).toContain('Alice');
    } finally {
      await client?.close();
      await new Promise<void>((resolve) => mockApi.close(() => resolve()));
      await rm(tmpOut, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
