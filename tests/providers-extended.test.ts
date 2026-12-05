import { describe, expect, it } from 'vitest';
import {
  AIProviderConfigSchema,
  SecurityPolicyConfigSchema,
  assertProviderUploadAllowed,
  createAIProvider,
  isLocalBaseUrl,
  listAIProviderStatuses,
  resolveProviderBaseUrl,
} from '@codeforge/ai-engine';

describe('Extended AI providers and local security policy', () => {
  it('lists all 10 supported providers with default models and local status', () => {
    const statuses = listAIProviderStatuses({});
    const names = statuses.map((s) => s.provider);
    expect(names).toEqual([
      'mock',
      'ollama',
      'openai',
      'anthropic',
      'groq',
      'xai',
      'openrouter',
      'openai-compatible',
      'bedrock',
      'vertex',
    ]);

    const ollama = statuses.find((s) => s.provider === 'ollama');
    expect(ollama?.isLocal).toBe(true);
    expect(ollama?.requireApiKey).toBe(false);
    expect(ollama?.configured).toBe(true);
  });

  it('resolves OLLAMA_HOST into /v1 baseUrl', () => {
    expect(resolveProviderBaseUrl('ollama', undefined, { OLLAMA_HOST: '127.0.0.1:11434' })).toBe(
      'http://127.0.0.1:11434/v1',
    );
  });

  it('allows local ollama and local openai-compatible without allowNetworkUpload', () => {
    const policy = SecurityPolicyConfigSchema.parse({ allowNetworkUpload: false });
    expect(isLocalBaseUrl('http://localhost:11434/v1')).toBe(true);
    expect(() => assertProviderUploadAllowed('ollama', policy)).not.toThrow();
    expect(() =>
      assertProviderUploadAllowed('openai-compatible', policy, 'http://127.0.0.1:8000/v1'),
    ).not.toThrow();
    expect(() =>
      assertProviderUploadAllowed('openai-compatible', policy, 'https://api.example.com/v1'),
    ).toThrow(/blocked by security policy/i);
    expect(() => assertProviderUploadAllowed('groq', policy)).toThrow(/blocked by security policy/i);
  });

  it('creates OpenAI-compatible provider instances for ollama, groq, xai, openrouter', () => {
    for (const provider of ['ollama', 'groq', 'xai', 'openrouter', 'openai-compatible'] as const) {
      const cfg = AIProviderConfigSchema.parse({ provider });
      const instance = createAIProvider(cfg);
      expect(instance.name).toBe(provider);
      expect(instance.model.length).toBeGreaterThan(0);
    }
  });
});
