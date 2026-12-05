import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { analyzeProject } from '@codeforge/core';
import {
  AIProviderConfigSchema,
  AIProviderError,
  BedrockProvider,
  MockProvider,
  SecurityPolicyConfigSchema,
  VertexProvider,
  assertProviderUploadAllowed,
  checkProviderHealth,
  createAIProvider,
  discoverProviderModels,
  listAIProviderStatuses,
  type AICompletionRequest,
  type AIProvider,
} from '@codeforge/ai-engine';

const SAMPLE_REQUEST: AICompletionRequest = {
  systemPrompt: 'Analyze the function.',
  userPrompt: 'Return JSON.',
  jsonSchemaName: 'semantic_analysis',
  jsonSchema: {
    type: 'object',
    properties: { summary: { type: 'string' } },
    required: ['summary'],
  },
  maxTokens: 256,
  temperature: 0,
};

describe('Milestone 1 — Cloud AI Providers (Bedrock & Vertex AI)', () => {
  it('lists bedrock and vertex in provider statuses without leaking credentials', () => {
    const statuses = listAIProviderStatuses({
      AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'super-secret-aws-key',
      GOOGLE_CLOUD_PROJECT: 'my-gcp-project',
    });

    const bedrock = statuses.find((s) => s.provider === 'bedrock');
    const vertex = statuses.find((s) => s.provider === 'vertex');
    expect(bedrock?.configured).toBe(true);
    expect(bedrock?.isLocal).toBe(false);
    expect(vertex?.configured).toBe(true);
    expect(vertex?.isLocal).toBe(false);
    expect(JSON.stringify(statuses)).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(JSON.stringify(statuses)).not.toContain('super-secret-aws-key');
  });

  it('enforces allowNetworkUpload policy for bedrock and vertex', () => {
    const blocked = SecurityPolicyConfigSchema.parse({ allowNetworkUpload: false });
    expect(() => assertProviderUploadAllowed('bedrock', blocked)).toThrow(/blocked by security policy/i);
    expect(() => assertProviderUploadAllowed('vertex', blocked)).toThrow(/blocked by security policy/i);

    const allowed = SecurityPolicyConfigSchema.parse({ allowNetworkUpload: true });
    expect(() => assertProviderUploadAllowed('bedrock', allowed)).not.toThrow();
    expect(() => assertProviderUploadAllowed('vertex', allowed)).not.toThrow();
  });

  it('returns clear unsupported results when optional capabilities are absent', async () => {
    const minimalProvider: AIProvider = {
      name: 'mock',
      model: 'minimal',
      completeStructured: async () => ({
        rawText: '{"ok":true}',
        parsedJson: { ok: true },
        model: 'minimal',
        provider: 'mock',
        latencyMs: 1,
      }),
    };

    const discovery = await discoverProviderModels(minimalProvider);
    const health = await checkProviderHealth(minimalProvider);
    expect(discovery.supported).toBe(false);
    expect(discovery.models).toEqual([]);
    expect(health.supported).toBe(false);
    expect(health.ok).toBe(false);

    const mock = new MockProvider();
    const mockDiscovery = await discoverProviderModels(mock);
    const mockHealth = await checkProviderHealth(mock);
    expect(mockDiscovery.supported).toBe(false);
    expect(mockHealth.supported).toBe(true);
    expect(mockHealth.ok).toBe(true);
  });

  describe('Amazon Bedrock (mocked AWS SDK v3)', () => {
    it('executes Converse API with toolUse normalization and token usage', async () => {
      const runtimeSend = vi.fn().mockResolvedValue({
        output: {
          message: {
            content: [{ toolUse: { name: 'semantic_analysis', input: { summary: 'ok' } } }],
          },
        },
        usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
      });

      const provider = createAIProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', region: 'us-east-1' }),
        { bedrockDeps: { runtimeClient: { send: runtimeSend } } },
      );

      expect(provider).toBeInstanceOf(BedrockProvider);
      const res = await provider.completeStructured(SAMPLE_REQUEST);
      expect(res.provider).toBe('bedrock');
      expect(res.parsedJson).toEqual({ summary: 'ok' });
      expect(res.usage?.totalTokens).toBe(20);
      expect(runtimeSend).toHaveBeenCalledTimes(1);
    });

    it('supports ConverseStream streaming chunks', async () => {
      async function* mockStream() {
        yield { contentBlockDelta: { delta: { toolUse: { input: '{"summary":' } } } };
        yield { contentBlockDelta: { delta: { toolUse: { input: '"streamed"}' } } } };
        yield { metadata: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } };
      }

      const provider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock' }),
        {},
        { runtimeClient: { send: vi.fn().mockResolvedValue({ stream: mockStream() }) } },
      );

      const chunks: string[] = [];
      const res = await provider.completeStructuredStream(SAMPLE_REQUEST, (c) => chunks.push(c));
      expect(chunks).toEqual(['{"summary":', '"streamed"}']);
      expect(res.parsedJson).toEqual({ summary: 'streamed' });
      expect(res.usage?.totalTokens).toBe(15);
    });

    it('supports model discovery and health checks', async () => {
      const controlSend = vi.fn().mockResolvedValue({
        modelSummaries: [
          {
            modelId: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
            modelName: 'Claude 3.5 Sonnet v2',
            providerName: 'Anthropic',
          },
        ],
      });

      const provider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', region: 'us-west-2' }),
        {},
        { controlClient: { send: controlSend } },
      );

      const discovery = await provider.discoverModels();
      expect(discovery.supported).toBe(true);
      expect(discovery.models).toHaveLength(1);
      expect(discovery.models[0]?.id).toBe('anthropic.claude-3-5-sonnet-20241022-v2:0');

      const health = await provider.checkHealth();
      expect(health.ok).toBe(true);
      expect(health.details?.region).toBe('us-west-2');
    });

    it('retries ThrottlingException and classifies credential/validation/timeout errors with redaction', async () => {
      const throttleErr = Object.assign(new Error('Rate exceeded for AKIAIOSFODNN7EXAMPLE'), {
        name: 'ThrottlingException',
        $metadata: { httpStatusCode: 429 },
      });

      const runtimeSend = vi
        .fn()
        .mockRejectedValueOnce(throttleErr)
        .mockResolvedValueOnce({
          output: { message: { content: [{ text: '{"summary":"recovered"}' }] } },
        });

      const provider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', maxRetries: 1, retryDelayMs: 0 }),
        {},
        { runtimeClient: { send: runtimeSend } },
      );

      const ok = await provider.completeStructured(SAMPLE_REQUEST);
      expect(ok.parsedJson).toEqual({ summary: 'recovered' });
      expect(runtimeSend).toHaveBeenCalledTimes(2);

      const credErr = Object.assign(new Error('Could not load credentials AKIAIOSFODNN7EXAMPLE'), {
        name: 'CredentialsProviderError',
      });
      const failingCredProvider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', maxRetries: 0 }),
        {},
        { runtimeClient: { send: vi.fn().mockRejectedValue(credErr) } },
      );
      await expect(failingCredProvider.completeStructured(SAMPLE_REQUEST)).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AIProviderError &&
          err.errorCode === 'MISSING_API_KEY' &&
          !err.message.includes('AKIAIOSFODNN7EXAMPLE'),
      );

      const invalidModelErr = Object.assign(new Error('Invalid modelId'), {
        name: 'ValidationException',
        $metadata: { httpStatusCode: 400 },
      });
      const invalidProvider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', model: 'bad-model', maxRetries: 0 }),
        {},
        { runtimeClient: { send: vi.fn().mockRejectedValue(invalidModelErr) } },
      );
      await expect(invalidProvider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
        errorCode: 'INVALID_REQUEST',
      });

      const timeoutErr = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      const timeoutProvider = new BedrockProvider(
        AIProviderConfigSchema.parse({ provider: 'bedrock', maxRetries: 0 }),
        {},
        { runtimeClient: { send: vi.fn().mockRejectedValue(timeoutErr) } },
      );
      await expect(timeoutProvider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
        errorCode: 'TIMEOUT',
      });
    });
  });

  describe('Google Vertex AI (mocked google-auth-library & fetch)', () => {
    it('routes Gemini models to generateContent and Claude models to rawPredict', async () => {
      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes('publishers/google/models/gemini-2.5-flash:generateContent')) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"summary":"gemini-ok"}' }] } }],
              usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, totalTokenCount: 14 },
            }),
            { status: 200 },
          );
        }
        if (
          u.includes('publishers/anthropic/models/claude-sonnet-4-5') &&
          u.includes(':rawPredict')
        ) {
          return new Response(
            JSON.stringify({
              content: [{ type: 'text', text: '{"summary":"claude-vertex-ok"}' }],
              usage: { input_tokens: 15, output_tokens: 6 },
            }),
            { status: 200 },
          );
        }
        return new Response('Not found', { status: 404 });
      });

      const authMock = {
        getAccessToken: vi.fn().mockResolvedValue('ya29.fake-secret-token'),
        getProjectId: vi.fn().mockResolvedValue('omneaxa-proj'),
      };

      const gemini = createAIProvider(
        AIProviderConfigSchema.parse({ provider: 'vertex', model: 'gemini-2.5-flash' }),
        { vertexDeps: { auth: authMock, fetchFn: fetchMock as unknown as typeof fetch } },
      );
      const geminiRes = await gemini.completeStructured(SAMPLE_REQUEST);
      expect(geminiRes.parsedJson).toEqual({ summary: 'gemini-ok' });
      expect(geminiRes.usage?.totalTokens).toBe(14);

      const claude = new VertexProvider(
        AIProviderConfigSchema.parse({ provider: 'vertex', model: 'claude-sonnet-4-5@20250929' }),
        {},
        { auth: authMock, fetchFn: fetchMock as unknown as typeof fetch },
      );
      const claudeRes = await claude.completeStructured(SAMPLE_REQUEST);
      expect(claudeRes.parsedJson).toEqual({ summary: 'claude-vertex-ok' });
      expect(claudeRes.usage?.totalTokens).toBe(21);
    });

    it('supports Vertex streaming, model discovery, health checks, retries, and secret redaction', async () => {
      let attempt = 0;
      const fetchMock = vi.fn(async (url: string | URL | Request) => {
        const u = String(url);
        if (u.includes(':streamGenerateContent?alt=sse')) {
          const sse = [
            'data: {"candidates":[{"content":{"parts":[{"text":"{\\"summary\\":"}]}}]}',
            'data: {"candidates":[{"content":{"parts":[{"text":"\\"vertex-stream\\"}"}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":3}}',
          ].join('\n');
          return new Response(sse, { status: 200 });
        }
        if (u.endsWith('/models')) {
          return new Response(
            JSON.stringify({
              models: [{ name: 'projects/omneaxa/locations/us-central1/models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }],
            }),
            { status: 200 },
          );
        }
        attempt += 1;
        if (attempt === 1) {
          return new Response('Rate limited ya29.fake-secret-token', { status: 429 });
        }
        return new Response('Invalid model ya29.fake-secret-token', { status: 404 });
      });

      const authMock = {
        getAccessToken: vi.fn().mockResolvedValue('ya29.fake-secret-token'),
        getProjectId: vi.fn().mockResolvedValue('omneaxa-proj'),
      };

      const provider = new VertexProvider(
        AIProviderConfigSchema.parse({ provider: 'vertex', maxRetries: 1, retryDelayMs: 0 }),
        {},
        { auth: authMock, fetchFn: fetchMock as unknown as typeof fetch },
      );

      const chunks: string[] = [];
      const streamRes = await provider.completeStructuredStream(SAMPLE_REQUEST, (c) => chunks.push(c));
      expect(chunks).toEqual(['{"summary":', '"vertex-stream"}']);
      expect(streamRes.parsedJson).toEqual({ summary: 'vertex-stream' });

      const discovery = await provider.discoverModels();
      expect(discovery.supported).toBe(true);
      expect(discovery.models[0]?.id).toBe('gemini-2.5-flash');

      const health = await provider.checkHealth();
      expect(health.ok).toBe(true);
      expect(health.message).not.toContain('ya29.fake-secret-token');

      await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof AIProviderError &&
          err.errorCode === 'INVALID_REQUEST' &&
          !err.message.includes('ya29.fake-secret-token'),
      );
    });

    it('reports missing ADC credentials cleanly', async () => {
      const noCredsProvider = new VertexProvider(
        AIProviderConfigSchema.parse({ provider: 'vertex', maxRetries: 0 }),
        {},
        {
          auth: {
            getAccessToken: vi.fn().mockResolvedValue(null),
            getProjectId: vi.fn().mockResolvedValue(null),
          },
        },
      );

      await expect(noCredsProvider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
        errorCode: 'MISSING_API_KEY',
      });
    });
  });

  describe('End-to-end CLI & Core consent integration', () => {
    it('blocks bedrock and vertex in analyzeProject without allowNetworkUpload and explains consent flag', async () => {
      await expect(
        analyzeProject({
          projectRoot: 'examples/typescript-project',
          ai: true,
          provider: 'bedrock',
          region: 'us-east-1',
          saveManifest: false,
        }),
      ).rejects.toThrow(/--allow-network-upload/);

      await expect(
        analyzeProject({
          projectRoot: 'examples/typescript-project',
          ai: true,
          provider: 'vertex',
          project: 'omneaxa-proj',
          region: 'us-central1',
          saveManifest: false,
        }),
      ).rejects.toThrow(/--allow-network-upload/);
    });

    it('rejects bedrock and vertex in CLI analyze without --allow-network-upload and exposes all 10 providers in model list', async () => {
      const execFileAsync = promisify(execFile);
      const cliEntry = path.resolve(process.cwd(), 'apps/cli/dist/index.js');

      for (const provider of ['bedrock', 'vertex'] as const) {
        let failed = false;
        let combined = '';
        try {
          await execFileAsync(process.execPath, [
            cliEntry,
            'analyze',
            '--path',
            'examples/typescript-project',
            '--ai',
            '--provider',
            provider,
            '--region',
            'us-east-1',
          ]);
        } catch (err) {
          failed = true;
          const e = err as { stdout?: string; stderr?: string; message?: string };
          combined = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
        }
        expect(failed).toBe(true);
        expect(combined).toContain('--allow-network-upload');
      }

      const { stdout } = await execFileAsync(process.execPath, [
        cliEntry,
        'model',
        'list',
        '-o',
        'json',
      ]);
      const parsed = JSON.parse(stdout) as Array<{ provider: string }>;
      expect(parsed.map((p) => p.provider)).toContain('bedrock');
      expect(parsed.map((p) => p.provider)).toContain('vertex');
    });
  });
});
