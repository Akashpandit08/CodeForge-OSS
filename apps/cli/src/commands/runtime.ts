import type { Command } from 'commander';
import {
  containsSecretPattern,
  createRuntime,
  parseRuntimeMode,
  type RuntimeConfigInput,
} from '@codeforge/runtime';
import { ConfigError } from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printSuccess } from '../ui/formatter.js';

interface RuntimeCliOptions {
  mode?: string;
  path?: string;
  projectId?: string;
  endpoint?: string;
  tenant?: string;
  tenantId?: string;
  tokenEnv?: string;
  output?: string;
}

function buildRuntimeConfigFromCli(opts: RuntimeCliOptions): RuntimeConfigInput {
  const mode = parseRuntimeMode(opts.mode);
  if (opts.tokenEnv && containsSecretPattern(opts.tokenEnv)) {
    throw new ConfigError(
      '--token-env must specify an environment variable name, never a literal secret token.',
    );
  }

  if (mode === 'local') {
    return {
      mode: 'local',
      projectId: opts.projectId ?? 'codeforge-project',
      generatedProjectDir: opts.path ?? '.',
      transport: 'stdio',
    };
  }
  return {
    mode: 'hosted',
    projectId: opts.projectId ?? 'codeforge-project',
    transport: 'streamable_http',
    auth: {
      type: 'bearer_env',
      tokenEnvVar: opts.tokenEnv,
      tenantId: opts.tenantId ?? opts.tenant,
    },
    hosted: {
      endpointUrl: opts.endpoint,
      allowSourceUpload: false,
      verifyTls: true,
    },
  };
}

export function registerRuntimeCommand(program: Command): void {
  const runtimeCmd = program
    .command('runtime')
    .description('Inspect CodeForge runtime mode capabilities and health');

  runtimeCmd
    .command('info')
    .description('Display runtime mode capabilities and security boundaries')
    .option('-m, --mode <mode>', 'Runtime mode: local | hosted', 'local')
    .option('-p, --path <dir>', 'Generated MCP project directory (local mode)', '.')
    .option('--project-id <id>', 'Project identifier', 'codeforge-project')
    .option('--endpoint <url>', 'Hosted runtime HTTPS endpoint URL (hosted mode)')
    .option('--tenant-id <id>', 'Tenant identifier (hosted mode)')
    .option('--tenant <id>', 'Alias for --tenant-id (hosted mode)')
    .option('--token-env <var>', 'Environment variable holding auth token (hosted mode)')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: RuntimeCliOptions) => {
      try {
        const format = parseOutputFormat(opts.output);
        const runtime = createRuntime(buildRuntimeConfigFromCli(opts));
        const info = runtime.getInfo();

        if (format === 'json') {
          console.log(JSON.stringify(info, null, 2));
          return;
        }

        printSuccess(`Runtime mode: ${info.mode} (state: ${info.state})`);
        console.log(`Project ID: ${info.projectId}`);
        console.log(`Transport:  ${info.transport}`);
        console.log(`Cloud acct: ${info.capabilities.requiresCloudAccount ? 'required' : 'not required'}`);
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });

  runtimeCmd
    .command('health')
    .description('Run offline runtime configuration and lifecycle health check')
    .option('-m, --mode <mode>', 'Runtime mode: local | hosted', 'local')
    .option('-p, --path <dir>', 'Generated MCP project directory (local mode)', '.')
    .option('--project-id <id>', 'Project identifier', 'codeforge-project')
    .option('--endpoint <url>', 'Hosted runtime HTTPS endpoint URL (hosted mode)')
    .option('--tenant-id <id>', 'Tenant identifier (hosted mode)')
    .option('--tenant <id>', 'Alias for --tenant-id (hosted mode)')
    .option('--token-env <var>', 'Environment variable holding auth token (hosted mode)')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: RuntimeCliOptions) => {
      try {
        const format = parseOutputFormat(opts.output);
        const runtime = createRuntime(buildRuntimeConfigFromCli(opts));
        try {
          await runtime.initialize();
          await runtime.validate();
          const report = await runtime.healthCheck();

          if (format === 'json') {
            console.log(JSON.stringify(report, null, 2));
            return;
          }

          printSuccess(`Runtime health (${report.mode}): ${report.status}`);
          console.log(`State: ${report.state}`);
        } finally {
          await runtime.dispose();
        }
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
