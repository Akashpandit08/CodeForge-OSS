import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from './errors.js';
import { DEFAULT_IGNORED_DIRS } from './security.js';

export const SupportedLanguageSchema = z.enum([
  'typescript',
  'python',
  'go',
  'java',
  'rust',
  'csharp',
]);

export const AIProviderIdSchema = z.enum([
  'mock',
  'openai',
  'anthropic',
  'ollama',
  'groq',
  'xai',
  'openrouter',
  'openai-compatible',
  'bedrock',
  'vertex',
]);
export type AIProviderId = z.infer<typeof AIProviderIdSchema>;

export const AIStageNameSchema = z.enum(['triage', 'generate', 'verify', 'fallback_generate']);
export type AIStageName = z.infer<typeof AIStageNameSchema>;

export const AIStageOverrideSchema = z.union([
  z.string().min(1),
  z.object({
    provider: AIProviderIdSchema.optional(),
    model: z.string().min(1).optional(),
  }),
]);
export type AIStageOverride = z.infer<typeof AIStageOverrideSchema>;

export const AIConfigSchema = z.object({
  provider: AIProviderIdSchema.default('mock'),
  model: z.string().min(1).optional(),
  baseUrl: z.string().url().optional(),
  apiKeyEnvVar: z.string().min(1).optional(),
  region: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  awsProfile: z.string().min(1).optional(),
  toolChoice: z.boolean().optional(),
  maxTokensField: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  temperature: z.boolean().optional(),
  headers: z.record(z.string().min(1), z.string()).optional(),
  models: z
    .object({
      triage: AIStageOverrideSchema.optional(),
      generate: AIStageOverrideSchema.optional(),
      verify: AIStageOverrideSchema.optional(),
      fallback_generate: AIStageOverrideSchema.optional(),
    })
    .optional(),
  hasSavedKey: z.boolean().optional(),
});
export type AIConfig = z.infer<typeof AIConfigSchema>;

export const GlobalCodeForgeConfigSchema = z.object({
  ai: AIConfigSchema.optional(),
});
export type GlobalCodeForgeConfig = z.infer<typeof GlobalCodeForgeConfigSchema>;

export const CodeForgeConfigSchema = z.object({
  projectName: z.string().min(1),
  scanDirs: z.array(z.string().min(1)).min(1).default(['.']),
  ignoredDirs: z.array(z.string().min(1)).default([...DEFAULT_IGNORED_DIRS]),
  languages: z
    .array(SupportedLanguageSchema)
    .min(1)
    .default(['typescript', 'python', 'go', 'java', 'rust', 'csharp']),
  maxFileSizeBytes: z
    .number()
    .int()
    .positive()
    .max(50 * 1024 * 1024)
    .default(1024 * 1024),
  frameworkDetection: z
    .object({
      enabled: z.boolean().default(true),
      minConfidence: z.number().min(0).max(1).default(0.4),
    })
    .default({}),
  output: z
    .object({
      format: z.enum(['text', 'json']).default('text'),
      manifestPath: z.string().min(1).default('.codeforge/manifest.json'),
    })
    .default({}),
  ai: AIConfigSchema.optional(),
  verbose: z.boolean().default(false),
});

export type CodeForgeConfig = z.infer<typeof CodeForgeConfigSchema>;

export const CODEFORGE_DIR = '.codeforge';
export const CONFIG_FILE_NAME = 'config.json';
export const MANIFEST_FILE_NAME = 'manifest.json';

export function createDefaultConfig(projectName: string): CodeForgeConfig {
  return CodeForgeConfigSchema.parse({
    projectName,
  });
}

export function getConfigPath(projectRoot: string): string {
  return path.join(projectRoot, CODEFORGE_DIR, CONFIG_FILE_NAME);
}

export async function loadConfig(projectRoot: string): Promise<CodeForgeConfig | null> {
  const configPath = getConfigPath(projectRoot);
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return CodeForgeConfigSchema.parse(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new ConfigError(`Failed to load CodeForge config at ${configPath}`, error);
  }
}

export async function saveConfig(projectRoot: string, config: CodeForgeConfig): Promise<string> {
  const validated = CodeForgeConfigSchema.parse(config);
  const dirPath = path.join(projectRoot, CODEFORGE_DIR);
  const configPath = getConfigPath(projectRoot);
  await fs.mkdir(dirPath, { recursive: true });
  await fs.writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return configPath;
}

export function getGlobalConfigPath(homeDir: string = os.homedir()): string {
  return path.join(homeDir, CODEFORGE_DIR, CONFIG_FILE_NAME);
}

export async function loadGlobalConfig(
  homeDir: string = os.homedir(),
): Promise<GlobalCodeForgeConfig | null> {
  const configPath = getGlobalConfigPath(homeDir);
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return GlobalCodeForgeConfigSchema.parse(parsed);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new ConfigError(`Failed to load global CodeForge config at ${configPath}`, error);
  }
}

export async function saveGlobalConfig(
  config: GlobalCodeForgeConfig,
  homeDir: string = os.homedir(),
): Promise<string> {
  const validated = GlobalCodeForgeConfigSchema.parse(config);
  const dirPath = path.join(homeDir, CODEFORGE_DIR);
  const configPath = getGlobalConfigPath(homeDir);
  await fs.mkdir(dirPath, { recursive: true });
  await fs.writeFile(configPath, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  return configPath;
}

export async function resetProjectAIConfig(projectRoot: string): Promise<boolean> {
  const existing = await loadConfig(projectRoot);
  if (!existing || !existing.ai) {
    return false;
  }
  const { ai: _removed, ...rest } = existing;
  void _removed;
  await saveConfig(projectRoot, CodeForgeConfigSchema.parse(rest));
  return true;
}

export async function resetGlobalAIConfig(homeDir: string = os.homedir()): Promise<boolean> {
  const existing = await loadGlobalConfig(homeDir);
  if (!existing || !existing.ai) {
    return false;
  }
  const { ai: _removed, ...rest } = existing;
  void _removed;
  await saveGlobalConfig(GlobalCodeForgeConfigSchema.parse(rest), homeDir);
  return true;
}

export interface EffectiveAIConfig {
  provider: AIProviderId;
  model?: string;
  baseUrl?: string;
  apiKeyEnvVar?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  toolChoice?: boolean;
  maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  temperature?: boolean;
  headers?: Record<string, string>;
  models?: {
    triage?: AIStageOverride;
    generate?: AIStageOverride;
    verify?: AIStageOverride;
    fallback_generate?: AIStageOverride;
  };
  source: 'cli' | 'env' | 'project' | 'global' | 'default';
}

export function resolveEffectiveAIConfig(options: {
  cli?: Partial<AIConfig>;
  projectConfig?: CodeForgeConfig | null;
  globalConfig?: GlobalCodeForgeConfig | null;
  env?: NodeJS.ProcessEnv;
}): EffectiveAIConfig {
  const cli = options.cli ?? {};
  const proj = options.projectConfig?.ai;
  const glob = options.globalConfig?.ai;
  const env = options.env ?? process.env;

  const envProviderRaw = env.CODEFORGE_LLM_PROVIDER?.trim().toLowerCase();
  const envProviderParsed = envProviderRaw ? AIProviderIdSchema.safeParse(envProviderRaw) : undefined;
  const envProvider = envProviderParsed?.success ? envProviderParsed.data : undefined;
  const envModel = env.CODEFORGE_LLM_MODEL?.trim() || undefined;
  const envBaseUrl = env.CODEFORGE_LLM_BASE_URL?.trim() || undefined;

  const provider: AIProviderId = cli.provider ?? envProvider ?? proj?.provider ?? glob?.provider ?? 'mock';
  const source: EffectiveAIConfig['source'] = cli.provider
    ? 'cli'
    : envProvider
      ? 'env'
      : proj?.provider
        ? 'project'
        : glob?.provider
          ? 'global'
          : 'default';

  const sameProviderProj =
    (!cli.provider || cli.provider === proj?.provider) &&
    (!envProvider || envProvider === proj?.provider)
      ? proj
      : undefined;
  const sameProviderGlob =
    (!cli.provider || cli.provider === glob?.provider) &&
    (!envProvider || envProvider === glob?.provider) &&
    (!proj?.provider || proj.provider === glob?.provider)
      ? glob
      : undefined;

  return {
    provider,
    model: cli.model ?? envModel ?? sameProviderProj?.model ?? sameProviderGlob?.model,
    baseUrl: cli.baseUrl ?? envBaseUrl ?? sameProviderProj?.baseUrl ?? sameProviderGlob?.baseUrl,
    apiKeyEnvVar:
      cli.apiKeyEnvVar ?? sameProviderProj?.apiKeyEnvVar ?? sameProviderGlob?.apiKeyEnvVar,
    region: cli.region ?? sameProviderProj?.region ?? sameProviderGlob?.region,
    project: cli.project ?? sameProviderProj?.project ?? sameProviderGlob?.project,
    awsProfile: cli.awsProfile ?? sameProviderProj?.awsProfile ?? sameProviderGlob?.awsProfile,
    toolChoice: cli.toolChoice ?? sameProviderProj?.toolChoice ?? sameProviderGlob?.toolChoice,
    maxTokensField:
      cli.maxTokensField ?? sameProviderProj?.maxTokensField ?? sameProviderGlob?.maxTokensField,
    temperature: cli.temperature ?? sameProviderProj?.temperature ?? sameProviderGlob?.temperature,
    headers: cli.headers ?? sameProviderProj?.headers ?? sameProviderGlob?.headers,
    models: {
      triage: cli.models?.triage ?? sameProviderProj?.models?.triage ?? sameProviderGlob?.models?.triage,
      generate:
        cli.models?.generate ?? sameProviderProj?.models?.generate ?? sameProviderGlob?.models?.generate,
      verify: cli.models?.verify ?? sameProviderProj?.models?.verify ?? sameProviderGlob?.models?.verify,
      fallback_generate:
        cli.models?.fallback_generate ??
        sameProviderProj?.models?.fallback_generate ??
        sameProviderGlob?.models?.fallback_generate,
    },
    source,
  };
}
