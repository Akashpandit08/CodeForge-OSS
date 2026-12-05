import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AIProviderError,
  MockProvider,
  createAIProvider,
  type AICompletionRequest,
} from '@codeforge/ai-engine';

const SAMPLE_REQUEST: AICompletionRequest = {
  systemPrompt: 'Analyze the function.',
  userPrompt: 'function add(a: number, b: number) { return a + b; }',
  jsonSchemaName: 'function_summary',
  jsonSchema: {
    type: 'object',
    properties: { purpose: { type: 'string' } },
    required: ['purpose'],
    additionalProperties: false,
  },
  maxTokens: 300,
  temperature: 0,
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 3 – Milestone 1: AI Provider Foundation', () => {
  it('executes MockProvider deterministically and tracks invocation count', async () => {
    const provider = createAIProvider(
      { provider: 'mock', model: 'mock-v1' },
      {
        mockOptions: {
          responseFactory: (req, idx) => ({
            purpose: `Analyzed ${req.jsonSchemaName}`,
            callIndex: idx,
          }),
        },
      },
    ) as MockProvider;

    const r1 = await provider.completeStructured(SAMPLE_REQUEST);
    const r2 = await provider.completeStructured(SAMPLE_REQUEST);

    expect(provider.invocationCount).toBe(2);
    expect(r1.provider).toBe('mock');
    expect(r1.model).toBe('mock-v1');
    expect(r1.parsedJson).toEqual({ purpose: 'Analyzed function_summary', callIndex: 1 });
    expect(r2.parsedJson).toEqual({ purpose: 'Analyzed function_summary', callIndex: 2 });
    expect(r1.usage?.totalTokens).toBeGreaterThan(0);
  });

  it('simulates errors in MockProvider', async () => {
    const provider = new MockProvider({
      simulatedError: new AIProviderError({
        message: 'Simulated failure',
        provider: 'mock',
        errorCode: 'RATE_LIMIT',
        retryable: true,
      }),
    });

    await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
      name: 'AIProviderError',
      errorCode: 'RATE_LIMIT',
      retryable: true,
    });
    expect(provider.invocationCount).toBe(1);
  });

  it('formats OpenAI structured JSON requests properly with mocked fetch', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ purpose: 'Adds two numbers' }) } }],
          usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'openai', model: 'gpt-4o-mini', maxRetries: 1, retryDelayMs: 0 },
      { env: { OPENAI_API_KEY: 'sk-test-openai-1234567890' } },
    );

    const res = await provider.completeStructured(SAMPLE_REQUEST);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-test-openai-1234567890',
    );
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.name).toBe('function_summary');
    expect(res.parsedJson).toEqual({ purpose: 'Adds two numbers' });
    expect(res.usage).toEqual({ inputTokens: 20, outputTokens: 10, totalTokens: 30 });
  });

  it('formats Anthropic structured JSON requests properly with mocked fetch', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: '{"purpose":"Adds two numbers"}' }],
          usage: { input_tokens: 25, output_tokens: 12 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'anthropic', model: 'claude-3-5-sonnet-latest', maxRetries: 1, retryDelayMs: 0 },
      { env: { ANTHROPIC_API_KEY: 'sk-ant-test-1234567890' } },
    );

    const res = await provider.completeStructured(SAMPLE_REQUEST);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect((init.headers as Record<string, string>)['x-api-key']).toBe(
      'sk-ant-test-1234567890',
    );
    expect((init.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('claude-3-5-sonnet-latest');
    expect(body.system).toContain('function_summary');
    expect(res.parsedJson).toEqual({ purpose: 'Adds two numbers' });
    expect(res.usage).toEqual({ inputTokens: 25, outputTokens: 12, totalTokens: 37 });
  });

  it('fails immediately when API key environment variable is missing', async () => {
    const provider = createAIProvider(
      { provider: 'openai', maxRetries: 2 },
      { env: {} },
    );

    await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
      errorCode: 'MISSING_API_KEY',
      retryable: false,
    });
  });

  it('does not retry authentication errors (HTTP 401) and redacts API keys', async () => {
    const secretKey = 'sk-secret-openai-999999999';
    const fetchMock = vi.fn(async () =>
      new Response(`Invalid API key provided: ${secretKey}`, { status: 401 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'openai', maxRetries: 3, retryDelayMs: 0 },
      { env: { OPENAI_API_KEY: secretKey } },
    );

    let caught: unknown;
    try {
      await provider.completeStructured(SAMPLE_REQUEST);
    } catch (err) {
      caught = err;
    }

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(caught).toBeInstanceOf(AIProviderError);
    expect((caught as AIProviderError).errorCode).toBe('AUTH_ERROR');
    expect((caught as AIProviderError).message).not.toContain(secretKey);
    expect((caught as AIProviderError).message).toContain('[REDACTED]');
  });

  it('retries rate limiting (HTTP 429) and succeeds when subsequent attempt passes', async () => {
    let attempts = 0;
    const fetchMock = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) {
        return new Response('Rate limit exceeded', { status: 429 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"purpose":"Recovered"}' } }],
        }),
        { status: 200 },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'openai', maxRetries: 2, retryDelayMs: 0 },
      { env: { OPENAI_API_KEY: 'sk-test-rate-limit-1234' } },
    );

    const res = await provider.completeStructured(SAMPLE_REQUEST);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.parsedJson).toEqual({ purpose: 'Recovered' });
  });

  it('enforces retry limits on persistent server errors (HTTP 503)', async () => {
    const fetchMock = vi.fn(async () => new Response('Service Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'anthropic', maxRetries: 2, retryDelayMs: 0 },
      { env: { ANTHROPIC_API_KEY: 'sk-ant-test-server-1234' } },
    );

    await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
      errorCode: 'SERVER_ERROR',
      statusCode: 503,
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3); // 1 initial + 2 retries
  });

  it('handles timeouts with normalized TIMEOUT error and respects retry limits', async () => {
    const fetchMock = vi.fn(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'openai', timeoutMs: 50, maxRetries: 1, retryDelayMs: 0 },
      { env: { OPENAI_API_KEY: 'sk-test-timeout-1234' } },
    );

    await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
      errorCode: 'TIMEOUT',
      retryable: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed JSON from provider without retrying', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{not valid json' } }],
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = createAIProvider(
      { provider: 'openai', maxRetries: 2, retryDelayMs: 0 },
      { env: { OPENAI_API_KEY: 'sk-test-badjson-1234' } },
    );

    await expect(provider.completeStructured(SAMPLE_REQUEST)).rejects.toMatchObject({
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
