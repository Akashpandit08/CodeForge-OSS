import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnalysisCache,
  AnthropicProvider,
  VertexProvider,
  applySmartNaming,
  collectDocsContext,
  computeCacheKey,
  type AIProvider,
} from '@codeforge/ai-engine';
import { generateMcpProject } from '@codeforge/core';
import {
  parseEndpointSelectionInput,
  pickEndpointsInteractively,
} from '../apps/cli/src/ui/endpoint-picker.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('Milestone 3 — E1 Interactive Endpoint Picker', () => {
  it('parses numbers, ranges, all, cancel, and invalid inputs safely', () => {
    expect(parseEndpointSelectionInput('1, 3', 4)).toEqual([0, 2]);
    expect(parseEndpointSelectionInput('2-4', 4)).toEqual([1, 2, 3]);
    expect(parseEndpointSelectionInput('all', 3)).toEqual([0, 1, 2]);
    expect(parseEndpointSelectionInput('q', 3)).toBe('cancel');
    expect(parseEndpointSelectionInput('', 3)).toBe('cancel');
    expect(parseEndpointSelectionInput('0', 3)).toBe('invalid');
    expect(parseEndpointSelectionInput('5', 3)).toBe('invalid');
  });

  it('handles interactive selection and cancellation via streams', async () => {
    const candidates = [
      {
        functionId: 'fn-1',
        toolName: 'get_users',
        shortDescription: 'Get users',
        sourceFilePath: 'src/users.ts',
        endpointLabel: 'GET /users',
        riskLevel: 'low' as const,
        approvalStatus: 'approved' as const,
        approvalReasons: [],
        confidence: 0.9,
        matchScore: 1,
      },
      {
        functionId: 'fn-2',
        toolName: 'create_user',
        shortDescription: 'Create user',
        sourceFilePath: 'src/users.ts',
        endpointLabel: 'POST /users',
        riskLevel: 'medium' as const,
        approvalStatus: 'approved' as const,
        approvalReasons: [],
        confidence: 0.9,
        matchScore: 1,
      },
    ];

    const input1 = new PassThrough();
    const output1 = new PassThrough();
    const pickPromise = pickEndpointsInteractively(candidates, { input: input1, output: output1 });
    input1.end('2\n');
    const picked = await pickPromise;
    expect(picked?.map((c) => c.functionId)).toEqual(['fn-2']);

    const input2 = new PassThrough();
    const output2 = new PassThrough();
    const cancelPromise = pickEndpointsInteractively(candidates, { input: input2, output: output2 });
    input2.end('q\n');
    const cancelled = await cancelPromise;
    expect(cancelled).toBeNull();
  });
});

describe('Milestone 3 — E2 Dedicated Smart Naming', () => {
  it('uses README/docs context, sanitizes secrets, and falls back deterministically on invalid or failing AI', async () => {
    const dir = await makeTempDir('cf-m3-smart-');
    await mkdir(path.join(dir, 'docs'), { recursive: true });
    await writeFile(
      path.join(dir, 'README.md'),
      'Billing Service API. Do not leak sk-ant-secret-key-1234567890.\n',
      'utf8',
    );

    const docs = await collectDocsContext(dir);
    expect(docs).toContain('Billing Service API');
    expect(docs).not.toContain('sk-ant-secret-key-1234567890');
    expect(docs).toContain('[REDACTED]');

    let capturedSystem = '';
    const mockProvider: AIProvider = {
      name: 'mock',
      model: 'mock-v1',
      async completeStructured(req) {
        capturedSystem = req.systemPrompt;
        if (req.userPrompt.includes('get_invoices')) {
          return {
            rawText: '{"toolName":"list_customer_invoices","shortDescription":"List customer invoices from the billing API."}',
            parsedJson: {
              toolName: 'list_customer_invoices',
              shortDescription: 'List customer invoices from the billing API.',
            },
            model: 'mock-v1',
            provider: 'mock',
            latencyMs: 1,
          };
        }
        // Invalid toolName triggers deterministic fallback
        return {
          rawText: '{"toolName":"123-invalid!","shortDescription":"bad"}',
          parsedJson: { toolName: '123-invalid!', shortDescription: 'bad' },
          model: 'mock-v1',
          provider: 'mock',
          latencyMs: 1,
        };
      },
    };

    const res = await applySmartNaming(
      [
        {
          functionId: 'f1',
          toolName: 'get_invoices',
          shortDescription: 'GET /invoices',
          sourceFilePath: 'src/invoices.ts',
          endpointMethod: 'GET',
          endpointPath: '/invoices',
        },
        {
          functionId: 'f2',
          toolName: 'create_invoice',
          shortDescription: 'POST /invoices',
          sourceFilePath: 'src/invoices.ts',
          endpointMethod: 'POST',
          endpointPath: '/invoices',
        },
      ],
      {
        provider: mockProvider,
        projectRoot: dir,
        sourceFiles: new Map([
          ['src/invoices.ts', 'const k = "sk-secret-token-99999999"; export function getInvoices() {}'],
        ]),
      },
    );

    expect(capturedSystem).toContain('Billing Service API');
    expect(res.results[0]).toEqual({
      functionId: 'f1',
      toolName: 'list_customer_invoices',
      shortDescription: 'List customer invoices from the billing API.',
      usedFallback: false,
    });
    expect(res.results[1]).toEqual({
      functionId: 'f2',
      toolName: 'create_invoice',
      shortDescription: 'POST /invoices',
      usedFallback: true,
    });
  });

  it('blocks remote smart-naming upload without allowNetworkUpload consent', async () => {
    const dir = await makeTempDir('cf-m3-consent-');
    const remoteProvider: AIProvider = {
      name: 'openai',
      model: 'gpt-4o-mini',
      async completeStructured() {
        return { rawText: '{}', parsedJson: {}, model: 'gpt-4o-mini', provider: 'openai', latencyMs: 1 };
      },
    };

    await expect(
      applySmartNaming(
        [
          {
            functionId: 'f1',
            toolName: 'get_items',
            shortDescription: 'GET /items',
            sourceFilePath: 'src/items.ts',
          },
        ],
        {
          provider: remoteProvider,
          projectRoot: dir,
          securityPolicy: { allowNetworkUpload: false },
        },
      ),
    ).rejects.toThrow(/allow-network-upload|blocked|upload/i);
  });
});

describe('Milestone 3 — E3 AI Prompt Caching', () => {
  it('attaches ephemeral cache_control on Anthropic when enablePromptCaching is true', async () => {
    let capturedBody: Record<string, unknown> = {};
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            content: [{ type: 'tool_use', name: 's', input: { ok: true } }],
            usage: {
              input_tokens: 100,
              output_tokens: 10,
              cache_creation_input_tokens: 80,
              cache_read_input_tokens: 20,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const provider = new AnthropicProvider(
      { provider: 'anthropic', model: 'claude-sonnet-4-5', timeoutMs: 5000, maxRetries: 0, retryDelayMs: 0 },
      { ANTHROPIC_API_KEY: 'sk-ant-test-123' },
    );

    const res = await provider.completeStructured({
      systemPrompt: 'Static docs prefix',
      userPrompt: 'Dynamic item',
      jsonSchemaName: 's',
      jsonSchema: { type: 'object' },
      enablePromptCaching: true,
    });

    expect(capturedBody.system).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('Static docs prefix'),
        cache_control: { type: 'ephemeral' },
      },
    ]);
    expect(res.usage?.cacheCreationInputTokens).toBe(80);
    expect(res.usage?.cacheReadInputTokens).toBe(20);
  });

  it('attaches ephemeral cache_control on Vertex Claude only, leaving Gemini unchanged', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      if (url.includes('publishers/anthropic')) {
        return new Response(
          JSON.stringify({
            content: [{ type: 'text', text: '{"ok":true}' }],
            usage: { input_tokens: 50, output_tokens: 5, cache_read_input_tokens: 40 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const authMock = {
      getProjectId: async () => 'test-proj',
      getAccessToken: async () => 'ya29.test-token',
    };

    const claudeVertex = new VertexProvider(
      { provider: 'vertex', model: 'claude-sonnet-4-5@20250929', timeoutMs: 5000, maxRetries: 0, retryDelayMs: 0 },
      {},
      { auth: authMock, fetchFn: fetchMock as unknown as typeof fetch },
    );
    const claudeRes = await claudeVertex.completeStructured({
      systemPrompt: 'Prefix',
      userPrompt: 'Item',
      jsonSchemaName: 's',
      jsonSchema: { type: 'object' },
      enablePromptCaching: true,
    });
    expect(Array.isArray(capturedBodies[0]?.system)).toBe(true);
    expect(claudeRes.usage?.cacheReadInputTokens).toBe(40);

    const geminiVertex = new VertexProvider(
      { provider: 'vertex', model: 'gemini-2.5-flash', timeoutMs: 5000, maxRetries: 0, retryDelayMs: 0 },
      {},
      { auth: authMock, fetchFn: fetchMock as unknown as typeof fetch },
    );
    await geminiVertex.completeStructured({
      systemPrompt: 'Prefix',
      userPrompt: 'Item',
      jsonSchemaName: 's',
      jsonSchema: { type: 'object' },
      enablePromptCaching: true,
    });
    expect(capturedBodies[1]?.systemInstruction).toBeDefined();
    expect(capturedBodies[1]?.system).toBeUndefined();
  });

  it('invalidates AnalysisCache keys when model or version changes', () => {
    const cache = new AnalysisCache<{ ok: boolean }>();
    const k1 = computeCacheKey({
      sourceHash: 'abc',
      contextVersion: '3.0',
      provider: 'anthropic',
      model: 'claude-3-5-haiku-latest',
    });
    const k2 = computeCacheKey({
      sourceHash: 'abc',
      contextVersion: '3.0',
      provider: 'anthropic',
      model: 'claude-sonnet-4-5',
    });
    cache.set(k1, { ok: true });
    expect(cache.get(k1)).toEqual({ ok: true });
    expect(cache.get(k2)).toBeUndefined();
  });
});

describe('Milestone 3 — E4 Generated Project Portability & .env.example', () => {
  it('generates portable standalone MCP project with .env.example free of real secrets', async () => {
    const outRoot = await makeTempDir('cf-m3-portability-');
    const outDir = path.join(outRoot, 'generated-mcp');
    const srcRoot = path.resolve(process.cwd(), 'examples/typescript-project');

    const res = await generateMcpProject({
      projectRoot: srcRoot,
      outputDir: outDir,
      ai: true,
      smartNames: true,
      provider: 'mock',
      force: true,
    });

    expect(res.writtenFiles.length).toBeGreaterThan(0);

    const envExample = await readFile(path.join(outDir, '.env.example'), 'utf8');
    expect(envExample).toContain('CODEFORGE_API_BASE_URL=');
    expect(envExample).toContain('CODEFORGE_API_TOKEN=');
    expect(envExample).not.toMatch(/sk-[A-Za-z0-9]{12,}/);
    expect(envExample).not.toContain('cf_live_');

    const pkg = JSON.parse(await readFile(path.join(outDir, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      main?: string;
    };
    expect(pkg.main).toBe('./dist/server.js');
    for (const [dep, ver] of Object.entries(pkg.dependencies ?? {})) {
      expect(dep).not.toMatch(/^@codeforge\//);
      expect(ver).not.toContain('workspace:');
    }
  });
});
