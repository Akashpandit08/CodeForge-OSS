import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { Command } from 'commander';
import {
  AIProviderNameSchema,
  OsCredentialStore,
  getAIProviderPreset,
  listAIProviderStatuses,
  redactSecret,
  resolveApiKeyWithStore,
  type AIProviderName,
} from '@codeforge/ai-engine';
import {
  CodeForgeConfigSchema,
  ConfigError,
  GlobalCodeForgeConfigSchema,
  createDefaultConfig,
  getConfigPath,
  getGlobalConfigPath,
  loadConfig,
  loadGlobalConfig,
  resetGlobalAIConfig,
  resolveEffectiveAIConfig,
  saveConfig,
  saveGlobalConfig,
  type CodeForgeConfig,
  type GlobalCodeForgeConfig,
} from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printSuccess } from '../ui/formatter.js';

const FORBIDDEN_SECRET_KEYS = new Set([
  'apikey',
  'api_key',
  'secret',
  'token',
  'password',
  'privatekey',
  'private_key',
  'ai.apikey',
  'ai.api_key',
  'ai.secret',
]);

function assertNotSecretKeyPath(keyPath: string): void {
  const norm = keyPath.trim().toLowerCase();
  if (FORBIDDEN_SECRET_KEYS.has(norm) || norm.endsWith('apikey') || norm.endsWith('secret')) {
    throw new ConfigError(
      `Refusing to store secret key "${keyPath}" in JSON configuration. Use "codeforge config keys set --provider <name> --key <key>" or environment variables instead.`,
    );
  }
}

function getByPath(obj: unknown, keyPath: string): unknown {
  const parts = keyPath.split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (typeof cur !== 'object' || cur === null || !(part in cur)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setByPath(obj: Record<string, unknown>, keyPath: string, rawValue: string): void {
  const parts = keyPath.split('.').filter(Boolean);
  if (parts.length === 0) {
    throw new ConfigError('Configuration key path cannot be empty.');
  }
  if (parts.some((p) => p === '__proto__' || p === 'constructor' || p === 'prototype')) {
    throw new ConfigError(`Invalid configuration key path "${keyPath}".`);
  }
  let parsedValue: unknown = rawValue;
  if (rawValue === 'true') parsedValue = true;
  else if (rawValue === 'false') parsedValue = false;
  else if (/^\d+(\.\d+)?$/.test(rawValue)) parsedValue = Number(rawValue);
  else if (
    (rawValue.startsWith('[') && rawValue.endsWith(']')) ||
    (rawValue.startsWith('{') && rawValue.endsWith('}'))
  ) {
    try {
      parsedValue = JSON.parse(rawValue);
    } catch {
      parsedValue = rawValue;
    }
  }

  let cur: Record<string, unknown> = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i]!;
    if (typeof cur[part] !== 'object' || cur[part] === null || Array.isArray(cur[part])) {
      cur[part] = {};
    }
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]!] = parsedValue;
}

function parseProviderName(value: string): AIProviderName {
  const parsed = AIProviderNameSchema.safeParse(value.toLowerCase());
  if (!parsed.success) {
    throw new ConfigError(
      `Unsupported AI provider "${value}". Supported: ${AIProviderNameSchema.options.join(', ')}.`,
    );
  }
  return parsed.data;
}

async function confirmPrompt(message: string, skip?: boolean): Promise<boolean> {
  if (skip) return true;
  if (!process.stdin.isTTY) {
    throw new ConfigError(
      'Confirmation required in non-interactive mode. Re-run with --yes to confirm.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question(`${message} [y/N]: `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function registerConfigCommand(program: Command): void {
  const configCmd = program
    .command('config')
    .description('Inspect, update, reset configuration, and manage OS-backed provider keys');

  configCmd
    .command('show')
    .description('Show project, global, and effective configuration with precedence (secrets redacted)')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('--global', 'Show global configuration only', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: { path: string; global?: boolean; output?: string }) => {
      try {
        const format = parseOutputFormat(opts.output);
        const projectRoot = path.resolve(opts.path);
        const projectConfig = opts.global ? null : await loadConfig(projectRoot);
        const globalConfig = await loadGlobalConfig();
        const effectiveAI = resolveEffectiveAIConfig({ projectConfig, globalConfig });

        const payload = {
          precedence: [
            '1. CLI flags',
            `2. Project config (${getConfigPath(projectRoot)})`,
            `3. Global config (${getGlobalConfigPath()})`,
            '4. Provider defaults',
          ],
          effectiveAI,
          projectConfig,
          globalConfig,
        };

        const safeJson = redactSecret(JSON.stringify(payload, null, 2));
        if (format === 'json') {
          console.log(safeJson);
          return;
        }

        console.log('Configuration Precedence:');
        for (const line of payload.precedence) {
          console.log(`  ${line}`);
        }
        console.log(`\nEffective AI Config (source=${effectiveAI.source}):`);
        console.log(`  provider=${effectiveAI.provider} model=${effectiveAI.model ?? '(default)'}`);
        if (projectConfig) {
          console.log(`\nProject Config (${getConfigPath(projectRoot)}):`);
          console.log(redactSecret(JSON.stringify(projectConfig, null, 2)));
        }
        if (globalConfig) {
          console.log(`\nGlobal Config (${getGlobalConfigPath()}):`);
          console.log(redactSecret(JSON.stringify(globalConfig, null, 2)));
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  configCmd
    .command('get <key>')
    .description('Get a configuration value by dot-path (e.g. ai.provider, languages)')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('--global', 'Read from global configuration', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (key: string, opts: { path: string; global?: boolean; output?: string }) => {
      try {
        const format = parseOutputFormat(opts.output);
        const projectRoot = path.resolve(opts.path);
        const target = opts.global
          ? await loadGlobalConfig()
          : ((await loadConfig(projectRoot)) ?? (await loadGlobalConfig()));

        const value = getByPath(target, key);
        if (value === undefined) {
          throw new ConfigError(`Configuration key "${key}" is not set.`);
        }

        const safe = redactSecret(
          typeof value === 'string' ? value : JSON.stringify(value, null, 2),
        );
        if (format === 'json') {
          console.log(JSON.stringify({ key, value: JSON.parse(JSON.stringify(value)) }, null, 2));
          return;
        }
        console.log(safe);
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  configCmd
    .command('set <key> <value>')
    .description('Set and schema-validate a project or global configuration value (no secrets)')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('--global', 'Write to global ~/.codeforge/config.json', false)
    .action(async (key: string, value: string, opts: { path: string; global?: boolean }) => {
      try {
        assertNotSecretKeyPath(key);
        const projectRoot = path.resolve(opts.path);

        if (opts.global) {
          const existing = ((await loadGlobalConfig()) ?? {}) as Record<string, unknown>;
          const clone = structuredClone(existing);
          setByPath(clone, key, value);
          const validated: GlobalCodeForgeConfig = GlobalCodeForgeConfigSchema.parse(clone);
          const savedPath = await saveGlobalConfig(validated);
          printSuccess(`Updated global config "${key}" in ${savedPath}.`);
        } else {
          const existing = ((await loadConfig(projectRoot)) ??
            createDefaultConfig(path.basename(projectRoot))) as Record<string, unknown>;
          const clone = structuredClone(existing);
          setByPath(clone, key, value);
          const validated: CodeForgeConfig = CodeForgeConfigSchema.parse(clone);
          const savedPath = await saveConfig(projectRoot, validated);
          printSuccess(`Updated project config "${key}" in ${savedPath}.`);
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  configCmd
    .command('reset')
    .description('Reset project or global configuration to defaults (requires confirmation or --yes)')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('--global', 'Reset global configuration', false)
    .option('--yes', 'Confirm reset without prompting', false)
    .action(async (opts: { path: string; global?: boolean; yes?: boolean }) => {
      try {
        const projectRoot = path.resolve(opts.path);
        const targetPath = opts.global ? getGlobalConfigPath() : getConfigPath(projectRoot);
        const approved = await confirmPrompt(
          `Reset ${opts.global ? 'global' : 'project'} configuration at ${targetPath}? OS keyring credentials will be preserved.`,
          opts.yes,
        );
        if (!approved) {
          printError('Configuration reset cancelled.');
          process.exitCode = 1;
          return;
        }

        if (opts.global) {
          await resetGlobalAIConfig();
          printSuccess(`Reset global configuration at ${targetPath}.`);
        } else {
          const existing = await loadConfig(projectRoot);
          const projectName = existing?.projectName ?? path.basename(projectRoot);
          await saveConfig(projectRoot, createDefaultConfig(projectName));
          printSuccess(`Reset project configuration to defaults at ${targetPath}.`);
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  const keysCmd = configCmd
    .command('keys')
    .description('Manage AI provider API keys in the OS credential store (never prints raw keys)');

  keysCmd
    .command('list')
    .description('List all providers and whether credentials are configured (env or OS keyring)')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action((opts: { path: string; output?: string }) => {
      try {
        const format = parseOutputFormat(opts.output);
        const projectRoot = path.resolve(opts.path);
        const statuses = listAIProviderStatuses().map((s) => {
          const preset = getAIProviderPreset(s.provider);
          const res = resolveApiKeyWithStore({
            provider: s.provider,
            envVarName: preset.apiKeyEnvVar,
            projectRoot,
          });
          return {
            provider: s.provider,
            authMode: preset.capabilities.authMode,
            configured: s.configured || res.source !== 'none',
            source: res.source !== 'none' ? res.source : s.configured ? 'env_or_chain' : 'none',
          };
        });

        if (format === 'json') {
          console.log(JSON.stringify(statuses, null, 2));
          return;
        }

        console.log('Provider Credential Status (raw keys are never displayed):');
        for (const item of statuses) {
          console.log(
            `  - ${item.provider.padEnd(18)} configured=${String(item.configured).padEnd(5)} source=${item.source}`,
          );
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  keysCmd
    .command('check')
    .description('Check whether a credential exists for a provider without exposing it')
    .requiredOption('--provider <name>', 'AI provider name')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action((opts: { provider: string; path: string }) => {
      try {
        const provider = parseProviderName(opts.provider);
        const preset = getAIProviderPreset(provider);
        const projectRoot = path.resolve(opts.path);
        const res = resolveApiKeyWithStore({
          provider,
          envVarName: preset.apiKeyEnvVar,
          projectRoot,
        });

        if (res.source === 'none') {
          printError(
            `No credential found for "${provider}" in environment or OS keyring.`,
          );
          process.exitCode = 1;
          return;
        }
        printSuccess(`Credential for "${provider}" is present (source=${res.source}).`);
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  keysCmd
    .command('set')
    .description('Save or replace a provider API key in the OS credential store')
    .requiredOption('--provider <name>', 'AI provider name')
    .requiredOption('--key <secret>', 'API key to store securely in OS keyring')
    .option('--global', 'Store in global scope (default: project scope)', false)
    .option('--yes', 'Confirm storing/replacing credential', false)
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action(
      async (opts: {
        provider: string;
        key: string;
        global?: boolean;
        yes?: boolean;
        path: string;
      }) => {
        try {
          const provider = parseProviderName(opts.provider);
          const projectRoot = path.resolve(opts.path);
          const approved = await confirmPrompt(
            `Save/replace API key for "${provider}" in OS credential store (${
              opts.global ? 'global' : 'project'
            } scope)?`,
            opts.yes,
          );
          if (!approved) {
            printError('Key storage cancelled.');
            process.exitCode = 1;
            return;
          }

          const store = new OsCredentialStore();
          const saved = store.saveApiKey(
            provider,
            opts.key,
            opts.global ? { scope: 'global' } : { scope: 'project', projectRoot },
          );
          printSuccess(
            `Stored API key for "${provider}" in OS credential store (${saved.masked}).`,
          );
        } catch (err) {
          printError(redactSecret((err as Error).message, opts.key));
          process.exitCode = 1;
        }
      },
    );

  keysCmd
    .command('remove')
    .description('Remove a saved provider API key from the OS credential store')
    .requiredOption('--provider <name>', 'AI provider name')
    .option('--global', 'Remove from global scope (default: project scope)', false)
    .option('--yes', 'Confirm removing credential', false)
    .option('-p, --path <dir>', 'Project root directory', '.')
    .action(async (opts: { provider: string; global?: boolean; yes?: boolean; path: string }) => {
      try {
        const provider = parseProviderName(opts.provider);
        const projectRoot = path.resolve(opts.path);
        const approved = await confirmPrompt(
          `Remove saved API key for "${provider}" from OS credential store (${
            opts.global ? 'global' : 'project'
          } scope)?`,
          opts.yes,
        );
        if (!approved) {
          printError('Key removal cancelled.');
          process.exitCode = 1;
          return;
        }

        const store = new OsCredentialStore();
        const removed = store.deleteApiKey(
          provider,
          opts.global ? { scope: 'global' } : { scope: 'project', projectRoot },
        );
        if (removed) {
          printSuccess(`Removed saved API key for "${provider}".`);
        } else {
          printSuccess(`No saved API key existed for "${provider}" in that scope.`);
        }
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });
}
