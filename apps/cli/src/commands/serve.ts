import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import {
  HostedRuntimeInterface,
  LocalRuntimeInterface,
  containsSecretPattern,
  createRuntime,
  parseRuntimeConfig,
  parseRuntimeMode,
  redactRuntimeText,
  type RuntimeConfigInput,
} from '@codeforge/runtime';
import { ConfigError, createLogger, type Logger } from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printWarning } from '../ui/formatter.js';

interface ServeCommandOptions {
  mode?: string;
  path?: string;
  transport?: string;
  config?: string;
  timeout?: string;
  concurrency?: string;
  verbose?: boolean;
  projectId?: string;
  endpoint?: string;
  tenant?: string;
  tenantId?: string;
  tokenEnv?: string;
  output?: string;
  dryRun?: boolean;
}

function parsePositiveInt(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ConfigError(`${label} must be a positive integer, received "${value}".`);
  }
  return num;
}

async function loadOptionalConfigFile(configPath?: string): Promise<Record<string, unknown>> {
  if (!configPath) return {};
  const resolved = path.resolve(configPath);
  const raw = await fs.readFile(resolved, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ConfigError(`Runtime config file "${resolved}" must contain a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

export function registerServeCommand(program: Command): void {
  program
    .command('serve')
    .description('Serve a generated MCP server in local or hosted runtime mode')
    .option('-m, --mode <mode>', 'Runtime mode: local | hosted', 'local')
    .option('-p, --path <dir>', 'Generated MCP project directory (local mode)', '.')
    .option('--transport <type>', 'MCP transport (local mode supports stdio)', 'stdio')
    .option('-c, --config <file>', 'Path to JSON runtime configuration file')
    .option('--timeout <ms>', 'Tool execution timeout in milliseconds')
    .option('--concurrency <n>', 'Maximum concurrent tool executions')
    .option('-v, --verbose', 'Emit diagnostic logs to stderr', false)
    .option('--project-id <id>', 'Project identifier', 'codeforge-project')
    .option('--endpoint <url>', 'Hosted runtime HTTPS endpoint URL (hosted mode)')
    .option('--tenant-id <id>', 'Tenant identifier (hosted mode)')
    .option('--tenant <id>', 'Alias for --tenant-id (hosted mode)')
    .option('--token-env <var>', 'Environment variable name holding auth token (hosted mode)')
    .option('-o, --output <format>', 'Output format for dry-run/hosted mode: text | json', 'text')
    .option('--dry-run', 'Validate configuration without starting the local MCP server', false)
    .action(async (opts: ServeCommandOptions) => {
      const controller = new AbortController();
      const logger = createLogger(opts.verbose ? 'debug' : 'error');

      try {
        const format = parseOutputFormat(opts.output);
        const fileCfg = await loadOptionalConfigFile(opts.config);
        const mode = parseRuntimeMode(
          opts.mode ?? (typeof fileCfg.mode === 'string' ? fileCfg.mode : undefined),
        );
        const timeoutMs = parsePositiveInt(opts.timeout, '--timeout');
        const maxConcurrentExecutions = parsePositiveInt(opts.concurrency, '--concurrency');
        const tenantId = opts.tenantId ?? opts.tenant;

        if (opts.tokenEnv && containsSecretPattern(opts.tokenEnv)) {
          throw new ConfigError(
            '--token-env must specify an environment variable name, never a literal secret token.',
          );
        }

        const rawConfig: RuntimeConfigInput =
          mode === 'local'
            ? {
                ...(fileCfg as Partial<RuntimeConfigInput>),
                mode: 'local',
                projectId:
                  opts.projectId ??
                  (typeof fileCfg.projectId === 'string' ? fileCfg.projectId : 'codeforge-project'),
                generatedProjectDir:
                  opts.path ??
                  (typeof fileCfg.generatedProjectDir === 'string'
                    ? fileCfg.generatedProjectDir
                    : '.'),
                transport: (opts.transport ?? 'stdio') as 'stdio',
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                ...(maxConcurrentExecutions !== undefined ? { maxConcurrentExecutions } : {}),
              }
            : {
                ...(fileCfg as Partial<RuntimeConfigInput>),
                mode: 'hosted',
                projectId:
                  opts.projectId ??
                  (typeof fileCfg.projectId === 'string' ? fileCfg.projectId : 'codeforge-project'),
                transport: (opts.transport ?? 'streamable_http') as 'streamable_http',
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                ...(maxConcurrentExecutions !== undefined ? { maxConcurrentExecutions } : {}),
                auth: {
                  type: 'bearer_env',
                  tokenEnvVar: opts.tokenEnv,
                  tenantId,
                },
                hosted: {
                  endpointUrl: opts.endpoint,
                  allowSourceUpload: false,
                  verifyTls: true,
                },
              };

        const validatedConfig = parseRuntimeConfig(rawConfig);

        if (opts.dryRun) {
          const runtime = createRuntime(validatedConfig, logger);
          const info = runtime.getInfo();
          if (format === 'json') {
            console.log(
              JSON.stringify(
                {
                  dryRun: true,
                  info,
                },
                null,
                2,
              ),
            );
            return;
          }
          printWarning(`Validated "${mode}" runtime configuration (--dry-run).`);
          return;
        }

        const stderrLogger: Logger = {
          debug: (msg, ...args) => {
            if (opts.verbose) console.error(`[DEBUG] ${msg}`, ...args);
          },
          info: (msg, ...args) => {
            if (opts.verbose) console.error(`[INFO] ${msg}`, ...args);
          },
          warn: (msg, ...args) => {
            console.error(`[WARN] ${msg}`, ...args);
          },
          error: (msg, ...args) => {
            console.error(`[ERROR] ${msg}`, ...args);
          },
        };

        if (mode === 'hosted') {
          const hostedRuntime = new HostedRuntimeInterface(validatedConfig, stderrLogger);
          try {
            await hostedRuntime.initialize(controller.signal);
            const validation = await hostedRuntime.validate();
            if (!validation.valid) {
              throw new ConfigError(
                `Hosted runtime validation failed: ${validation.errors.join('; ')}`,
              );
            }
            const startRes = await hostedRuntime.start(controller.signal);
            const health = await hostedRuntime.healthCheck();
            await hostedRuntime.stop('CLI hosted connection check complete');
            await hostedRuntime.dispose();

            if (format === 'json') {
              console.log(JSON.stringify({ start: startRes, health }, null, 2));
              return;
            }
            printWarning(`Connected to hosted runtime (${validatedConfig.hosted.endpointUrl}).`);
            return;
          } catch (err) {
            await hostedRuntime.dispose().catch(() => undefined);
            throw new ConfigError(
              `Hosted connection failed (local fallback is disabled): ${redactRuntimeText(
                err instanceof Error ? err.message : String(err),
              )}`,
            );
          }
        }

        const localRuntime = new LocalRuntimeInterface(validatedConfig, stderrLogger, {
          stdioMode: ['inherit', 'inherit', 'pipe'],
          onStderrLine: (line) => {
            if (opts.verbose) {
              console.error(`[codeforge-local] ${line}`);
            }
          },
        });

        const shutdown = async (sig: string) => {
          controller.abort();
          await localRuntime.stop(`Received ${sig}`);
          await localRuntime.dispose();
        };

        const onSigInt = () => void shutdown('SIGINT');
        const onSigTerm = () => void shutdown('SIGTERM');
        process.once('SIGINT', onSigInt);
        process.once('SIGTERM', onSigTerm);

        try {
          await localRuntime.initialize(controller.signal);
          const validation = await localRuntime.validate();
          if (!validation.valid) {
            console.error(`Local runtime validation failed: ${validation.errors.join('; ')}`);
            await localRuntime.dispose();
            process.exitCode = 1;
            return;
          }

          await localRuntime.start(controller.signal);
          const child = localRuntime.getChildProcess();
          if (child) {
            await new Promise<void>((resolve) => {
              child.once('close', (code) => {
                if (typeof code === 'number' && code !== 0) {
                  process.exitCode = code;
                }
                resolve();
              });
              child.once('error', () => {
                process.exitCode = 1;
                resolve();
              });
            });
          }
          await localRuntime.dispose();
        } finally {
          process.removeListener('SIGINT', onSigInt);
          process.removeListener('SIGTERM', onSigTerm);
        }
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
