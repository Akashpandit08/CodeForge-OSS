import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AIProviderError,
  FallbackAIProvider,
  OpenAIProvider,
  type AIProvider,
} from '@codeforge/ai-engine';
import { analyzeProject, generateMcpProject } from '@codeforge/core';

const tempDirs: string[] = [];

async function makeTempProject(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cf-e1-'));
  tempDirs.push(dir);
  await mkdir(path.join(dir, '.codeforge'), { recursive: true });
  await mkdir(path.join(dir, 'src'), { recursive: true });
  await writeFile(
    path.join(dir, 'src', 'math.ts'),
    `/** Adds two numbers */\nexport function addNumbers(a: number, b: number): number { return a + b; }\n`,
    'utf8',
  );
  return dir;
}

function makeMockProvider(
  name: AIProvider['name'],
  model: string,
  impl: () => Promise<unknown>,
): AIProvider {
  return {
    name,
    model,
    async completeStructured() {
      const parsedJson = await impl();
      return {
        rawText: JSON.stringify(parsedJson),
        parsedJson,
        model,
        provider: name,
        latencyMs: 1,
      };
    },
  };
}

const REQ = {
  systemPrompt: 'System',
  userPrompt: 'User',
  jsonSchemaName: 'test_schema',
  jsonSchema: { type: 'object' },
};

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('E1 — Runtime Overload Fallback (fallback_generate)', () => {
  it('returns primary result when primary provider succeeds without invoking fallback', async () => {
    const resolveFallback = vi.fn(() =>
      makeMockProvider('mock', 'fallback', async () => ({ ok: 'fallback' })),
    );
    const provider = new FallbackAIProvider({
      primary: makeMockProvider('openai', 'gpt-4o', async () => ({ ok: 'primary' })),
      resolveFallback,
    });

    const res = await provider.completeStructured(REQ);
    expect(res.parsedJson).toEqual({ ok: 'primary' });
    expect(resolveFallback).not.toHaveBeenCalled();
  });

  it('falls back when primary returns 429 RATE_LIMIT after exhausting retries', async () => {
    let primaryCalls = 0;
    let fallbackCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('primary.internal')) {
          primaryCalls += 1;
          return new Response('rate limited', { status: 429 });
        }
        fallbackCalls += 1;
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '{"ok":"fallback"}' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const primary = new OpenAIProvider(
      {
        provider: 'openai-compatible',
        baseUrl: 'https://primary.internal/v1',
        model: 'primary-model',
        timeoutMs: 5000,
        maxRetries: 1,
        retryDelayMs: 0,
      },
      {},
    );
    const fallback = new OpenAIProvider(
      {
        provider: 'openai-compatible',
        baseUrl: 'https://fallback.internal/v1',
        model: 'fallback-model',
        timeoutMs: 5000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      {},
    );

    const provider = new FallbackAIProvider({ primary, resolveFallback: () => fallback });
    const res = await provider.completeStructured(REQ);

    expect(primaryCalls).toBe(2); // 1 initial + 1 retry
    expect(fallbackCalls).toBe(1);
    expect(res.parsedJson).toEqual({ ok: 'fallback' });
  });

  it('falls back when primary returns 503 SERVER_ERROR and redacts secrets in diagnostics', async () => {
    const warnings: string[] = [];
    const primary = makeMockProvider('openai', 'gpt-4o', async () => {
      throw new AIProviderError({
        message: 'openai server error (HTTP 503) using sk-secret-token-1234567890',
        provider: 'openai',
        errorCode: 'SERVER_ERROR',
        statusCode: 503,
        retryable: true,
      });
    });
    const fallback = makeMockProvider('anthropic', 'claude-sonnet-4-5', async () => ({
      ok: 'recovered',
    }));

    const provider = new FallbackAIProvider({
      primary,
      resolveFallback: () => fallback,
      onFallback: (info) => warnings.push(info.reason),
    });

    const res = await provider.completeStructured(REQ);
    expect(res.parsedJson).toEqual({ ok: 'recovered' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain('sk-secret-token-1234567890');
    expect(warnings[0]).toContain('[REDACTED]');
  });

  it('throws when both primary and fallback providers fail', async () => {
    const primary = makeMockProvider('openai', 'gpt-4o', async () => {
      throw new AIProviderError({
        message: 'rate limit',
        provider: 'openai',
        errorCode: 'RATE_LIMIT',
        statusCode: 429,
        retryable: true,
      });
    });
    const fallback = makeMockProvider('groq', 'llama-3.3', async () => {
      throw new AIProviderError({
        message: 'fallback unavailable',
        provider: 'groq',
        errorCode: 'SERVER_ERROR',
        statusCode: 503,
        retryable: true,
      });
    });

    const provider = new FallbackAIProvider({
      primary,
      resolveFallback: () => fallback,
    });

    await expect(provider.completeStructured(REQ)).rejects.toMatchObject({
      provider: 'groq',
      errorCode: 'SERVER_ERROR',
    });
  });

  it('does NOT trigger fallback on AUTH_ERROR (401)', async () => {
    const resolveFallback = vi.fn(() =>
      makeMockProvider('mock', 'fallback', async () => ({ ok: true })),
    );
    const primary = makeMockProvider('openai', 'gpt-4o', async () => {
      throw new AIProviderError({
        message: 'unauthorized',
        provider: 'openai',
        errorCode: 'AUTH_ERROR',
        statusCode: 401,
        retryable: false,
      });
    });

    const provider = new FallbackAIProvider({ primary, resolveFallback });
    await expect(provider.completeStructured(REQ)).rejects.toMatchObject({
      errorCode: 'AUTH_ERROR',
    });
    expect(resolveFallback).not.toHaveBeenCalled();
  });

  it('does NOT trigger fallback on INVALID_REQUEST (400)', async () => {
    const resolveFallback = vi.fn(() =>
      makeMockProvider('mock', 'fallback', async () => ({ ok: true })),
    );
    const primary = makeMockProvider('openai', 'gpt-4o', async () => {
      throw new AIProviderError({
        message: 'bad schema',
        provider: 'openai',
        errorCode: 'INVALID_REQUEST',
        statusCode: 400,
        retryable: false,
      });
    });

    const provider = new FallbackAIProvider({ primary, resolveFallback });
    await expect(provider.completeStructured(REQ)).rejects.toMatchObject({
      errorCode: 'INVALID_REQUEST',
    });
    expect(resolveFallback).not.toHaveBeenCalled();
  });

  it('blocks remote fallback_generate provider when allowNetworkUpload is false', async () => {
    const dir = await makeTempProject();
    await writeFile(
      path.join(dir, '.codeforge', 'config.json'),
      JSON.stringify({
        projectName: 'demo',
        ai: {
          provider: 'mock',
          models: {
            fallback_generate: { provider: 'openai', model: 'gpt-4o' },
          },
        },
      }),
      'utf8',
    );

    // Force mock generate to fail transiently? Actually we can verify that if primary is mock
    // and fallback is remote, fallback cannot bypass security policy when triggered.
    const provider = new FallbackAIProvider({
      primary: makeMockProvider('mock', 'mock-v1', async () => {
        throw new AIProviderError({
          message: 'overloaded',
          provider: 'mock',
          errorCode: 'RATE_LIMIT',
          retryable: true,
        });
      }),
      resolveFallback: async () => {
        const { assertProviderUploadAllowed, SecurityPolicyConfigSchema } = await import(
          '@codeforge/ai-engine'
        );
        const policy = SecurityPolicyConfigSchema.parse({ allowNetworkUpload: false });
        assertProviderUploadAllowed('openai', policy);
        return makeMockProvider('openai', 'gpt-4o', async () => ({ ok: true }));
      },
    });

    await expect(provider.completeStructured(REQ)).rejects.toThrow(/allow-network-upload|blocked|upload/i);
  });

  it('preserves existing analyzeProject and generateMcpProject behavior when fallback_generate is not configured', async () => {
    const dir = await makeTempProject();
    const analysis = await analyzeProject({
      projectRoot: dir,
      ai: true,
      provider: 'mock',
      saveManifest: true,
    });
    expect(analysis.manifest.aiAnalysis?.tools.length).toBeGreaterThan(0);

    const outDir = path.join(dir, 'mcp-out');
    const generated = await generateMcpProject({
      projectRoot: dir,
      outputDir: outDir,
      ai: true,
      provider: 'mock',
      force: true,
    });
    expect(generated.totalCandidates).toBeGreaterThan(0);
    expect(generated.writtenFiles.length).toBeGreaterThan(0);
  });

  it('aborts cleanly on cancellation during fallback', async () => {
    const controller = new AbortController();
    const primary = makeMockProvider('openai', 'gpt-4o', async () => {
      controller.abort();
      throw new AIProviderError({
        message: 'rate limit',
        provider: 'openai',
        errorCode: 'RATE_LIMIT',
        retryable: true,
      });
    });
    const resolveFallback = vi.fn(() =>
      makeMockProvider('mock', 'fallback', async () => ({ ok: true })),
    );

    const provider = new FallbackAIProvider({ primary, resolveFallback });
    await expect(
      provider.completeStructured({ ...REQ, signal: controller.signal }),
    ).rejects.toMatchObject({ errorCode: 'RATE_LIMIT' });
    expect(resolveFallback).not.toHaveBeenCalled();
  });

  it('prevents infinite fallback loops if a FallbackAIProvider is nested', async () => {
    const innerFallback = makeMockProvider('mock', 'inner-fallback', async () => ({ ok: true }));
    const nested = new FallbackAIProvider({
      primary: makeMockProvider('groq', 'groq-1', async () => {
        throw new AIProviderError({
          message: 'groq 503',
          provider: 'groq',
          errorCode: 'SERVER_ERROR',
          retryable: true,
        });
      }),
      resolveFallback: () => innerFallback,
    });

    const outer = new FallbackAIProvider({
      primary: makeMockProvider('openai', 'gpt-4o', async () => {
        throw new AIProviderError({
          message: 'openai 429',
          provider: 'openai',
          errorCode: 'RATE_LIMIT',
          retryable: true,
        });
      }),
      resolveFallback: () => nested,
    });

    // Outer unwraps nested to nested.primary, so it stops after one hop instead of chaining
    await expect(outer.completeStructured(REQ)).rejects.toMatchObject({
      provider: 'groq',
      errorCode: 'SERVER_ERROR',
    });
  });
});
