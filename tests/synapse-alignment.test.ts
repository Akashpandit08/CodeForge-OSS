import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  OpenAIProvider,
  resolveStageModelConfig,
  validateProviderCredentials,
} from '@codeforge/ai-engine';
import { ProjectScanner } from '@codeforge/scanner';
import {
  appendLedgerEntry,
  readLedgerEntries,
  resolveEffectiveAIConfig,
} from '@codeforge/shared';
import { loadDotEnv } from '../apps/cli/src/config/env-loader.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('Synapse CLI alignment features', () => {
  it('resolves CODEFORGE_LLM_* env overrides and fallback_generate stage', () => {
    const effective = resolveEffectiveAIConfig({
      projectConfig: {
        projectName: 'demo',
        scanDirs: ['.'],
        ignoredDirs: ['node_modules'],
        languages: ['typescript'],
        maxFileSizeBytes: 1024 * 1024,
        frameworkDetection: { enabled: true, minConfidence: 0.4 },
        output: { format: 'text', manifestPath: '.codeforge/manifest.json' },
        verbose: false,
        ai: {
          provider: 'openai',
          model: 'gpt-4o-mini',
          toolChoice: false,
          maxTokensField: 'max_completion_tokens',
          temperature: false,
          headers: { 'X-Route': 'a100' },
          models: {
            fallback_generate: 'gpt-4o',
          },
        },
      },
      env: {
        CODEFORGE_LLM_PROVIDER: 'openai',
        CODEFORGE_LLM_MODEL: 'gpt-5',
        CODEFORGE_LLM_BASE_URL: 'https://proxy.internal/v1',
      },
    });

    expect(effective.source).toBe('env');
    expect(effective.provider).toBe('openai');
    expect(effective.model).toBe('gpt-5');
    expect(effective.baseUrl).toBe('https://proxy.internal/v1');
    expect(effective.toolChoice).toBe(false);
    expect(effective.maxTokensField).toBe('max_completion_tokens');
    expect(effective.temperature).toBe(false);
    expect(effective.headers).toEqual({ 'X-Route': 'a100' });

    const fallbackStage = resolveStageModelConfig('fallback_generate', effective);
    expect(fallbackStage.model).toBe('gpt-4o');
    expect(fallbackStage.toolChoice).toBe(false);
    expect(fallbackStage.headers).toEqual({ 'X-Route': 'a100' });
  });

  it('supports GROK_API_KEY and CODEFORGE_LLM_API_KEY fallbacks', () => {
    expect(
      validateProviderCredentials('xai', undefined, { GROK_API_KEY: 'grok-key-123' }),
    ).toBe('grok-key-123');
    expect(
      validateProviderCredentials('xai', undefined, {
        XAI_API_KEY: 'xai-wins',
        GROK_API_KEY: 'grok-key-123',
      }),
    ).toBe('xai-wins');
    expect(
      validateProviderCredentials('openai', undefined, {
        CODEFORGE_LLM_API_KEY: 'universal-ci-key',
      }),
    ).toBe('universal-ci-key');
  });

  it('sends forced tool_choice, max_completion_tokens, and omits temperature for gpt-5', async () => {
    let capturedBody: Record<string, unknown> = {};
    let capturedHeaders: Record<string, string> = {};

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      type: 'function',
                      function: { name: 'EmitPlan', arguments: '{"ok":true}' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const provider = new OpenAIProvider(
      {
        provider: 'openai',
        model: 'gpt-5',
        toolChoice: true,
        headers: { 'X-Custom': 'yes' },
        timeoutMs: 5000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      { OPENAI_API_KEY: 'sk-test-123456' },
    );

    const res = await provider.completeStructured({
      systemPrompt: 'System',
      userPrompt: 'User',
      jsonSchemaName: 'EmitPlan',
      jsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    });

    expect(res.parsedJson).toEqual({ ok: true });
    expect(capturedBody.max_completion_tokens).toBe(1500);
    expect(capturedBody.max_tokens).toBeUndefined();
    expect(capturedBody.temperature).toBeUndefined();
    expect(capturedBody.tool_choice).toEqual({
      type: 'function',
      function: { name: 'EmitPlan' },
    });
    expect(capturedHeaders['X-Custom']).toBe('yes');
  });

  it('emulates tool_choice via json_object when disabled and tolerates content JSON', async () => {
    let capturedBody: Record<string, unknown> = {};

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"ok":true}' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const provider = new OpenAIProvider(
      {
        provider: 'ollama',
        model: 'qwen3-coder:30b',
        timeoutMs: 5000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      {},
    );

    const res = await provider.completeStructured({
      systemPrompt: 'System',
      userPrompt: 'User',
      jsonSchemaName: 'EmitPlan',
      jsonSchema: { type: 'object' },
    });

    expect(res.parsedJson).toEqual({ ok: true });
    expect(capturedBody.response_format).toEqual({ type: 'json_object' });
    expect(capturedBody.tool_choice).toBeUndefined();
    expect(Array.isArray(capturedBody.tools)).toBe(true);
  });

  it('uses native tool_use on AnthropicProvider and parses tool_use input', async () => {
    let capturedBody: Record<string, unknown> = {};

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            content: [{ type: 'tool_use', name: 'EmitPlan', input: { summary: 'ok' } }],
            usage: { input_tokens: 12, output_tokens: 8 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const provider = new AnthropicProvider(
      {
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        timeoutMs: 5000,
        maxRetries: 0,
        retryDelayMs: 0,
      },
      { ANTHROPIC_API_KEY: 'sk-ant-test-123' },
    );

    const res = await provider.completeStructured({
      systemPrompt: 'System',
      userPrompt: 'User',
      jsonSchemaName: 'EmitPlan',
      jsonSchema: { type: 'object' },
    });

    expect(res.parsedJson).toEqual({ summary: 'ok' });
    expect(capturedBody.tool_choice).toEqual({ type: 'tool', name: 'EmitPlan' });
    expect(Array.isArray(capturedBody.tools)).toBe(true);
  });

  it('appends and filters JSONL session ledger entries', async () => {
    const dir = await makeTempDir('cf-ledger-');
    await appendLedgerEntry(dir, {
      sessionId: 'sess-1',
      command: 'scan',
      phase: 'scan',
      status: 'started',
    });
    await appendLedgerEntry(dir, {
      sessionId: 'sess-2',
      command: 'build',
      phase: 'generate',
      status: 'completed',
      message: 'Done',
    });

    const all = await readLedgerEntries(dir);
    expect(all).toHaveLength(2);
    const filtered = await readLedgerEntries(dir, { sessionId: 'sess-2' });
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.message).toBe('Done');
  });

  it('loads .env from CWD without overriding existing env vars', async () => {
    const dir = await makeTempDir('cf-env-');
    await writeFile(
      path.join(dir, '.env'),
      '# comment\nNEW_VAR="hello"\nEXISTING_VAR=from_file\n',
      'utf8',
    );
    const env: NodeJS.ProcessEnv = { EXISTING_VAR: 'already_set' };
    const count = loadDotEnv(dir, env);
    expect(count).toBe(1);
    expect(env.NEW_VAR).toBe('hello');
    expect(env.EXISTING_VAR).toBe('already_set');
  });

  it('skips large binary files in 64KB prefilter', async () => {
    const dir = await makeTempDir('cf-prefilter-');
    const largeBinary = Buffer.alloc(70_000, 0x61);
    largeBinary[100] = 0x00; // NUL byte in first 64KB
    await writeFile(path.join(dir, 'binary_like.ts'), largeBinary);
    await writeFile(path.join(dir, 'clean.ts'), 'export const ok = 1;\n', 'utf8');

    const scanner = new ProjectScanner();
    const res = await scanner.discover({ projectRoot: dir, languages: ['typescript'] });
    expect(res.files.map((f) => f.relativePath)).toEqual(['clean.ts']);
    expect(res.skippedFiles).toEqual([
      {
        relativePath: 'binary_like.ts',
        reason: 'binary',
        detail: 'Binary content detected in 64KB prefilter',
      },
    ]);
  });
});
