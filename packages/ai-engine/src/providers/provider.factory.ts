import { AIProviderConfigSchema, type AIProviderConfig } from '../types.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { BedrockProvider, type BedrockProviderDependencies } from './bedrock.provider.js';
import { MockProvider, type MockProviderOptions } from './mock.provider.js';
import { OpenAIProvider } from './openai.provider.js';
import type { AIProvider } from './provider.interface.js';
import { VertexProvider, type VertexProviderDependencies } from './vertex.provider.js';

export interface CreateAIProviderOptions {
  env?: NodeJS.ProcessEnv;
  mockOptions?: MockProviderOptions;
  bedrockDeps?: BedrockProviderDependencies;
  vertexDeps?: VertexProviderDependencies;
}

export function createAIProvider(
  config: AIProviderConfig,
  options: CreateAIProviderOptions = {},
): AIProvider {
  const resolved = AIProviderConfigSchema.parse(config);
  const env = options.env ?? process.env;

  switch (resolved.provider) {
    case 'mock':
      return new MockProvider({
        model: resolved.model,
        ...options.mockOptions,
      });
    case 'openai':
    case 'ollama':
    case 'groq':
    case 'xai':
    case 'openrouter':
    case 'openai-compatible':
      return new OpenAIProvider(resolved, env);
    case 'anthropic':
      return new AnthropicProvider(resolved, env);
    case 'bedrock':
      return new BedrockProvider(resolved, env, options.bedrockDeps);
    case 'vertex':
      return new VertexProvider(resolved, env, options.vertexDeps);
  }
}
