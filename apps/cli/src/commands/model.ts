import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { Command } from 'commander';
import {
  AIProviderNameSchema,
  OsCredentialStore,
  checkProviderHealth,
  createAIProvider,
  getAIProviderPreset,
  isLocalBaseUrl,
  listAIProviderStatuses,
  redactSecret,
  resolveApiKeyWithStore,
  resolveProviderBaseUrl,
  resolveStageModelConfig,
  toAIProviderConfig,
  type AIProviderName,
} from '@codeforge/ai-engine';
import {
  AIStageNameSchema,
  ConfigError,
  createDefaultConfig,
  getConfigPath,
  getGlobalConfigPath,
  loadConfig,
  loadGlobalConfig,
  resetGlobalAIConfig,
  resetProjectAIConfig,
  resolveEffectiveAIConfig,
  saveConfig,
  saveGlobalConfig,
  type AIConfig,
  type AIStageName,
} from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printSuccess } from '../ui/formatter.js';

function parseProviderName(value: string): AIProviderName {
  const parsed = AIProviderNameSchema.safeParse(value.toLowerCase());
  if (!parsed.success) {
    throw new ConfigError(
      `Unsupported AI provider "${value}". Supported: ${AIProviderNameSchema.options.join(', ')}.`,
    );
  }
  return parsed.data;
}

function parseStageName(value: string): AIStageName {
  const parsed = AIStageNameSchema.safeParse(value.toLowerCase());
  if (!parsed.success) {
    throw new ConfigError(
      `Unsupported stage "${value}". Supported: ${AIStageNameSchema.options.join(', ')}.`,
    );
  }
  return parsed.data;
}

async function confirmAction(promptText: string, skipConfirm?: boolean): Promise<boolean> {
  if (skipConfirm) return true;
  if (!process.stdin.isTTY) {
    throw new ConfigError(
      'Confirmation required in non-interactive mode. Re-run with --yes to confirm.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question(`${promptText} [y/N]: `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function registerModelCommand(program: Command): void {
  const showEffectiveConfig = async (opts: { path: string; output?: string }): Promise<void> => {
    try {
      const format = parseOutputFormat(opts.output);
      const projectRoot = path.resolve(opts.path);
      const projectConfig = await loadConfig(projectRoot);
      const globalConfig = await loadGlobalConfig();
      const effective = resolveEffectiveAIConfig({ projectConfig, globalConfig });

      const stages = (['triage', 'generate', 'verify', 'fallback_generate'] as const).map((stage) => {
        const resolved = resolveStageModelConfig(stage, effective);
        const preset = getAIProviderPreset(resolved.provider);
        const keyRes = resolveApiKeyWithStore({
          provider: resolved.provider,
          envVarName: resolved.apiKeyEnvVar ?? preset.apiKeyEnvVar,
          projectRoot,
        });
        return {
          stage,
          provider: resolved.provider,
          model: resolved.model,
          credentialSource: keyRes.source,
        };
      });

      const summary = {
        source: effective.source,
        provider: effective.provider,
        model: effective.model ?? getAIProviderPreset(effective.provider).defaultModel,
        baseUrl: effective.baseUrl,
        region: effective.region,
        project: effective.project,
        stages,
      };

      if (format === 'json') {
        console.log(JSON.stringify(summary, null, 2));
        return;
      }

      console.log(`Effective AI Configuration (source: ${summary.source}):`);
      console.log(`  Provider: ${summary.provider}`);
      console.log(`  Model:    ${summary.model}`);
      if (summary.baseUrl) console.log(`  Base URL: ${summary.baseUrl}`);
      if (summary.region) console.log(`  Region:   ${summary.region}`);
      if (summary.project) console.log(`  Project:  ${summary.project}`);
      console.log('  Stages:');
      for (const s of summary.stages) {
        console.log(
          `    - ${s.stage.padEnd(8)} provider=${s.provider} model=${s.model} keySource=${s.credentialSource}`,
        );
      }
    } catch (err) {
      printError(redactSecret((err as Error).message));
      process.exitCode = 1;
    }
  };

  const modelCmd = program
    .command('model')
    .description('Inspect, configure, check, and reset local or cloud AI model providers')
    .action(async () => {
      await showEffectiveConfig({ path: '.', output: 'text' });
    });

  modelCmd
    .command('show')
    .description('Show effective resolved AI provider, per-stage models, and credential source')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(showEffectiveConfig);

  modelCmd
    .command('list')
    .description('List all supported AI providers, default models, and credential status')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action((opts: { output?: string }) => {
      try {
        const format = parseOutputFormat(opts.output);
        const statuses = listAIProviderStatuses();
        if (format === 'json') {
          console.log(JSON.stringify(statuses, null, 2));
          return;
        }

        console.log('Supported AI Providers:');
        for (const item of statuses) {
          const locality = item.isLocal ? 'local' : 'remote';
          const status = item.configured ? 'ready' : `missing ${item.apiKeyEnvVar ?? 'key'}`;
          console.log(
            `  - ${item.provider.padEnd(18)} [${locality}] model=${item.defaultModel} (${status})`,
          );
          if (item.baseUrl) {
            console.log(`      baseUrl: ${item.baseUrl}`);
          }
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  modelCmd
    .command('set')
    .description('Save project or global AI provider/model settings (never stores raw keys in JSON)')
    .requiredOption('--provider <name>', 'AI provider name')
    .option('--model <name>', 'Default model name')
    .option('--triage <model>', 'Model override for triage/semantic analysis stage')
    .option('--generate <model>', 'Model override for tool generation stage')
    .option('--verify <model>', 'Model override for verification stage')
    .option('--fallback-generate <model>', 'Fallback model override for generation overloads')
    .option('--base-url <url>', 'Custom base URL for Ollama or OpenAI-compatible endpoints')
    .option('--region <region>', 'Cloud provider region (Bedrock / Vertex AI)')
    .option('--project <id>', 'Google Cloud project ID (Vertex AI)')
    .option('--aws-profile <name>', 'AWS shared profile name (Bedrock)')
    .option('--no-tool-choice', 'Disable tool_choice and use JSON mode + schema in prompt')
    .option('--max-completion-tokens', 'Send max_completion_tokens instead of max_tokens', false)
    .option('--no-temperature', 'Omit temperature field from requests')
    .option(
      '--header <header>',
      'Extra request header ("Name: Value"), repeatable',
      (val: string, prev: string[]) => [...prev, val],
      [] as string[],
    )
    .option('--global', 'Write configuration to global ~/.codeforge/config.json', false)
    .option('--save-key <key>', 'Store API key securely in the OS credential store')
    .option('--yes', 'Confirm saving key or non-interactive actions', false)
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action(
      async (opts: {
        provider: string;
        model?: string;
        triage?: string;
        generate?: string;
        verify?: string;
        fallbackGenerate?: string;
        baseUrl?: string;
        region?: string;
        project?: string;
        awsProfile?: string;
        toolChoice?: boolean;
        maxCompletionTokens?: boolean;
        temperature?: boolean;
        header?: string[];
        global?: boolean;
        saveKey?: string;
        yes?: boolean;
        path: string;
      }) => {
        try {
          const provider = parseProviderName(opts.provider);
          const preset = getAIProviderPreset(provider);
          const projectRoot = path.resolve(opts.path);

          let hasSavedKey = false;
          let maskedKey: string | undefined;
          if (opts.saveKey !== undefined) {
            const approved = await confirmAction(
              `Store API key for "${provider}" in the OS credential store (${opts.global ? 'global' : 'project'
              } scope)?`,
              opts.yes,
            );
            if (!approved) {
              printError('Aborted saving API key.');
              process.exitCode = 1;
              return;
            }
            const store = new OsCredentialStore();
            const saved = store.saveApiKey(
              provider,
              opts.saveKey,
              opts.global ? { scope: 'global' } : { scope: 'project', projectRoot },
            );
            hasSavedKey = true;
            maskedKey = saved.masked;
          }

          const modelsBlock =
            opts.triage || opts.generate || opts.verify || opts.fallbackGenerate
              ? {
                  ...(opts.triage ? { triage: opts.triage } : {}),
                  ...(opts.generate ? { generate: opts.generate } : {}),
                  ...(opts.verify ? { verify: opts.verify } : {}),
                  ...(opts.fallbackGenerate ? { fallback_generate: opts.fallbackGenerate } : {}),
                }
              : undefined;

          const parsedHeaders: Record<string, string> = {};
          for (const rawHeader of opts.header ?? []) {
            const colonIdx = rawHeader.indexOf(':');
            if (colonIdx <= 0) {
              throw new ConfigError(`Invalid header "${rawHeader}". Expected "Name: Value".`);
            }
            const name = rawHeader.slice(0, colonIdx).trim();
            const value = rawHeader.slice(colonIdx + 1).trim();
            if (!name) {
              throw new ConfigError(`Invalid header "${rawHeader}". Header name cannot be empty.`);
            }
            parsedHeaders[name] = value;
          }

          const aiConfig: AIConfig = {
            provider,
            model: opts.model ?? preset.defaultModel,
            baseUrl: opts.baseUrl ?? resolveProviderBaseUrl(provider),
            apiKeyEnvVar: preset.apiKeyEnvVar,
            ...(opts.region ? { region: opts.region } : {}),
            ...(opts.project ? { project: opts.project } : {}),
            ...(opts.awsProfile ? { awsProfile: opts.awsProfile } : {}),
            ...(opts.toolChoice === false ? { toolChoice: false } : {}),
            ...(opts.maxCompletionTokens ? { maxTokensField: 'max_completion_tokens' as const } : {}),
            ...(opts.temperature === false ? { temperature: false } : {}),
            ...(Object.keys(parsedHeaders).length > 0 ? { headers: parsedHeaders } : {}),
            ...(modelsBlock ? { models: modelsBlock } : {}),
            ...(hasSavedKey ? { hasSavedKey: true } : {}),
          };

          let savedPath: string;
          if (opts.global) {
            const existingGlobal = (await loadGlobalConfig()) ?? {};
            existingGlobal.ai = aiConfig;
            savedPath = await saveGlobalConfig(existingGlobal);
          } else {
            const existing =
              (await loadConfig(projectRoot)) ?? createDefaultConfig(path.basename(projectRoot));
            existing.ai = aiConfig;
            savedPath = await saveConfig(projectRoot, existing);
          }

          printSuccess(
            `Saved ${opts.global ? 'global' : 'project'} AI configuration (provider=${aiConfig.provider}, model=${aiConfig.model}) to ${savedPath}.${maskedKey ? ` Stored credential in OS keyring (${maskedKey}).` : ''
            }`,
          );
        } catch (err) {
          printError(redactSecret((err as Error).message, opts.saveKey));
          process.exitCode = 1;
        }
      },
    );

  modelCmd
    .command('check')
    .description('Verify provider configuration, credentials, and endpoint health')
    .option('--provider <name>', 'AI provider to check')
    .option('--stage <name>', 'Stage to check: triage | generate | verify')
    .option('--base-url <url>', 'Override base URL')
    .option('--region <region>', 'Cloud provider region')
    .option('--project <id>', 'Google Cloud project ID')
    .option('--aws-profile <name>', 'AWS shared profile name')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action(
      async (opts: {
        provider?: string;
        stage?: string;
        baseUrl?: string;
        region?: string;
        project?: string;
        awsProfile?: string;
        path: string;
      }) => {
        try {
          const projectRoot = path.resolve(opts.path);
          const projectConfig = await loadConfig(projectRoot);
          const globalConfig = await loadGlobalConfig();
          const effective = resolveEffectiveAIConfig({
            cli: {
              provider: opts.provider ? parseProviderName(opts.provider) : undefined,
              baseUrl: opts.baseUrl,
              region: opts.region,
              project: opts.project,
              awsProfile: opts.awsProfile,
            },
            projectConfig,
            globalConfig,
          });

          const stageName = opts.stage ? parseStageName(opts.stage) : 'generate';
          const stageCfg = resolveStageModelConfig(stageName, effective);
          const preset = getAIProviderPreset(stageCfg.provider);

          if (stageCfg.provider === 'mock') {
            printSuccess('Provider "mock" is ready (offline deterministic mode).');
            return;
          }

          const keyRes = resolveApiKeyWithStore({
            provider: stageCfg.provider,
            envVarName: stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar,
            projectRoot,
          });
          const envWithKey =
            keyRes.apiKey && (stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar)
              ? { ...process.env, [stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar!]: keyRes.apiKey }
              : process.env;

          if (preset.requireApiKey && !keyRes.apiKey) {
            throw new ConfigError(
              `Provider "${stageCfg.provider}" requires environment variable ${preset.apiKeyEnvVar} or a key saved via "codeforge model set --save-key".`,
            );
          }

          if (
            (stageCfg.provider === 'ollama' || stageCfg.provider === 'openai-compatible') &&
            stageCfg.baseUrl &&
            isLocalBaseUrl(stageCfg.baseUrl)
          ) {
            const probeUrl = `${stageCfg.baseUrl.replace(/\/+$/, '')}/models`;
            const response = await fetch(probeUrl, { signal: AbortSignal.timeout(3000) });
            if (!response.ok) {
              throw new ConfigError(
                `Local provider "${stageCfg.provider}" responded with HTTP ${response.status} at ${probeUrl}.`,
              );
            }
            printSuccess(`Local provider "${stageCfg.provider}" is reachable at ${stageCfg.baseUrl}.`);
            return;
          }

          const instance = createAIProvider(toAIProviderConfig(stageCfg), { env: envWithKey });
          const health = await checkProviderHealth(instance);
          if (!health.ok) {
            throw new ConfigError(redactSecret(health.message, keyRes.apiKey));
          }
          printSuccess(
            `${redactSecret(health.message, keyRes.apiKey)} (keySource=${keyRes.source})`,
          );
        } catch (err) {
          printError(redactSecret((err as Error).message));
          process.exitCode = 1;
        }
      },
    );

  modelCmd
    .command('reset')
    .description('Reset project or global AI model configuration to defaults (preserves other config & credentials)')
    .option('--global', 'Reset global ~/.codeforge/config.json AI configuration', false)
    .option('--yes', 'Confirm destructive reset without prompting', false)
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action(async (opts: { global?: boolean; yes?: boolean; path: string }) => {
      try {
        const projectRoot = path.resolve(opts.path);
        const targetPath = opts.global ? getGlobalConfigPath() : getConfigPath(projectRoot);
        const approved = await confirmAction(
          `Reset ${opts.global ? 'global' : 'project'} AI configuration in ${targetPath}? Unrelated settings and OS credentials will be preserved.`,
          opts.yes,
        );
        if (!approved) {
          printError('Reset cancelled.');
          process.exitCode = 1;
          return;
        }

        const changed = opts.global
          ? await resetGlobalAIConfig()
          : await resetProjectAIConfig(projectRoot);

        if (changed) {
          printSuccess(
            `Reset ${opts.global ? 'global' : 'project'} AI configuration at ${targetPath}.`,
          );
        } else {
          printSuccess(
            `No custom ${opts.global ? 'global' : 'project'} AI configuration found at ${targetPath}; already using defaults.`,
          );
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });
}
