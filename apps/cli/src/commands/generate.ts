import { randomUUID } from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import type { Command } from 'commander';
import { AIProviderNameSchema, redactSecret, type AIProviderName } from '@codeforge/ai-engine';
import {
  analyzeProject,
  generateMcpProject,
  planGenerationFromManifest,
  type GenerationCandidatePreview,
  type GenerationSelectionMode,
} from '@codeforge/core';
import { ConfigError, appendLedgerEntry } from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import {
  createProgressReporter,
  formatGenerationReport,
  printError,
  printSuccess,
} from '../ui/formatter.js';
import { pickEndpointsInteractively } from '../ui/endpoint-picker.js';

export interface GenerateCommandOptions {
  path: string;
  out: string;
  transport?: string;
  includeHighRisk?: boolean;
  ai?: boolean;
  smartNames?: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  allowNetworkUpload?: boolean;
  force?: boolean;
  output?: string;
  auto?: boolean;
  endpoints?: string;
  allEndpoints?: boolean;
  custom?: boolean;
  query?: string;
  yes?: boolean;
}

function parseProvider(value?: string): AIProviderName | undefined {
  if (value === undefined) return undefined;
  const parsed = AIProviderNameSchema.safeParse(value.toLowerCase());
  if (!parsed.success) {
    throw new ConfigError(
      `Unsupported AI provider "${value}". Supported providers: ${AIProviderNameSchema.options.join(', ')}.`,
    );
  }
  return parsed.data;
}

function parseTransport(value?: string): 'stdio' {
  const raw = (value ?? 'stdio').toLowerCase();
  if (raw === 'stdio') return 'stdio';
  throw new ConfigError(`Unsupported transport "${value}". Supported transports: stdio.`);
}

function resolveSelectionMode(opts: GenerateCommandOptions): {
  mode: GenerationSelectionMode;
  endpointSelectors?: string[];
  query?: string;
} {
  const modes: GenerationSelectionMode[] = [];
  if (opts.auto) modes.push('auto');
  if (opts.endpoints !== undefined) modes.push('endpoints');
  if (opts.allEndpoints) modes.push('all-endpoints');
  if (opts.custom || opts.query !== undefined) modes.push('custom');

  if (modes.length > 1) {
    throw new ConfigError(
      `Conflicting generation mode flags (${modes.join(', ')}). Specify only one of --auto, --endpoints, --all-endpoints, or --custom.`,
    );
  }

  const mode = modes[0] ?? 'default';
  if (mode === 'custom' && !opts.query?.trim()) {
    throw new ConfigError('--custom requires --query "<request>" describing the desired tools.');
  }

  const endpointSelectors =
    mode === 'endpoints'
      ? (opts.endpoints ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

  return {
    mode,
    endpointSelectors,
    query: opts.query?.trim(),
  };
}

function printCandidatePreview(candidates: GenerationCandidatePreview[], mode: GenerationSelectionMode): void {
  console.log(`\nProposed MCP Tools (${mode} mode — ${candidates.length} selected):`);
  for (const [idx, c] of candidates.entries()) {
    const target = c.endpointLabel ? `${c.endpointLabel} (${c.sourceFilePath})` : c.sourceFilePath;
    console.log(
      `  ${idx + 1}. ${c.toolName} [risk=${c.riskLevel}, approval=${c.approvalStatus}] -> ${target}`,
    );
    console.log(`     ${c.shortDescription}`);
  }
  console.log('');
}

async function confirmGeneration(
  count: number,
  outDir: string,
  skipConfirm?: boolean,
): Promise<boolean> {
  if (skipConfirm) return true;
  if (!process.stdin.isTTY) {
    throw new ConfigError(
      'Confirmation required before writing generated MCP server files in non-interactive mode. Re-run with --yes to confirm.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (
      await rl.question(`Generate ${count} MCP tool(s) into "${outDir}"? [y/N]: `)
    )
      .trim()
      .toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function registerGenerateCommand(program: Command): void {
  program
    .command('generate')
    .description('Generate a standalone TypeScript MCP server from a scanned project')
    .option('-p, --path <dir>', 'Source project root directory', '.')
    .requiredOption('--out <dir>', 'Output directory for generated MCP server')
    .option('--transport <type>', 'MCP transport: stdio', 'stdio')
    .option('--include-high-risk', 'Explicitly include high-risk tools (excluded by default)', false)
    .option('--ai', 'Enable Phase 3 AI semantic enrichment during generation', false)
    .option(
      '--provider <name>',
      `AI provider: ${AIProviderNameSchema.options.join(' | ')}`,
    )
    .option('--model <name>', 'Override AI model name')
    .option('--base-url <url>', 'Override provider base URL')
    .option('--region <region>', 'Cloud provider region (Bedrock / Vertex AI)')
    .option('--project <id>', 'Google Cloud project ID (Vertex AI)')
    .option('--aws-profile <name>', 'AWS shared profile name (Bedrock)')
    .option(
      '--allow-network-upload',
      'Explicitly authorize sending bounded code snippets to an external AI provider',
      false,
    )
    .option('--auto', 'Automatically discover, rank, preview, and confirm MCP tools', false)
    .option('--endpoints <list>', 'Comma-separated endpoints ("METHOD /path", "/path", or tool/handler names)')
    .option('--all-endpoints', 'Generate tools for all eligible discovered HTTP endpoints', false)
    .option('--custom', 'Compose tools from a natural-language --query against discovered code', false)
    .option('-q, --query <request>', 'Natural-language description of desired tools (used with --custom)')
    .option('--smart-names', 'Use AI enrichment to generate descriptive tool names and summaries', false)
    .option('--yes', 'Confirm generation without interactive prompt (for CI/non-interactive use)', false)
    .option('-f, --force', 'Overwrite existing output directory', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: GenerateCommandOptions) => {
      await runGenerateCommand(opts);
    });
}

export async function runGenerateCommand(
  opts: GenerateCommandOptions,
  commandName: 'generate' | 'build' = 'generate',
): Promise<void> {
  let progress: ReturnType<typeof createProgressReporter> | undefined;
  const sessionId = randomUUID().slice(0, 8);

  try {
    const format = parseOutputFormat(opts.output);
    const transport = parseTransport(opts.transport);
    const provider = parseProvider(opts.provider);
    const selection = resolveSelectionMode(opts);
    const enableAi = Boolean(opts.ai || opts.smartNames);
    progress = createProgressReporter(format === 'text');

    await appendLedgerEntry(opts.path, {
      sessionId,
      command: commandName,
      phase: 'generate',
      status: 'started',
      message: `mode=${selection.mode}, ai=${enableAi}`,
    }).catch(() => undefined);

    let selectedFunctionIds: string[] | undefined;

    if (selection.mode !== 'default') {
      const analysis = await analyzeProject({
        projectRoot: opts.path,
        ai: enableAi,
        provider,
        model: opts.model,
        baseUrl: opts.baseUrl,
        region: opts.region,
        project: opts.project,
        awsProfile: opts.awsProfile,
        allowNetworkUpload: Boolean(opts.allowNetworkUpload),
        saveManifest: false,
        onProgress: (event) => {
          progress?.update(`[${event.phase}] ${event.current}/${event.total} ${event.message}`);
        },
      });

      const plan = planGenerationFromManifest(analysis.manifest, {
        mode: selection.mode,
        includeHighRisk: Boolean(opts.includeHighRisk),
        endpointSelectors: selection.endpointSelectors,
        query: selection.query,
      });

      progress.clear();
      let chosenCandidates = plan.selected;

      if (selection.mode === 'auto' && process.stdin.isTTY && !opts.yes) {
        const picked = await pickEndpointsInteractively(plan.selected);
        if (!picked || picked.length === 0) {
          await appendLedgerEntry(opts.path, {
            sessionId,
            command: commandName,
            phase: 'generate',
            status: 'paused',
            message: picked === null ? 'Endpoint selection cancelled by user' : 'No endpoints selected',
          }).catch(() => undefined);
          printError(picked === null ? 'Generation cancelled by user.' : 'No endpoints selected.');
          process.exitCode = 1;
          return;
        }
        chosenCandidates = picked;
      }

      if (format === 'text') {
        printCandidatePreview(chosenCandidates, selection.mode);
      }

      if (selection.mode === 'auto' || selection.mode === 'custom') {
        const approved = await confirmGeneration(
          chosenCandidates.length,
          opts.out,
          opts.yes,
        );
        if (!approved) {
          await appendLedgerEntry(opts.path, {
            sessionId,
            command: commandName,
            phase: 'generate',
            status: 'paused',
            message: 'Generation cancelled by user',
          }).catch(() => undefined);
          printError('Generation cancelled by user.');
          process.exitCode = 1;
          return;
        }
      }

      selectedFunctionIds = chosenCandidates.map((s) => s.functionId);
    }

    const result = await generateMcpProject({
      projectRoot: opts.path,
      outputDir: opts.out,
      transport,
      includeHighRisk: Boolean(opts.includeHighRisk),
      ai: enableAi,
      smartNames: Boolean(opts.smartNames),
      provider,
      model: opts.model,
      baseUrl: opts.baseUrl,
      region: opts.region,
      project: opts.project,
      awsProfile: opts.awsProfile,
      allowNetworkUpload: Boolean(opts.allowNetworkUpload),
      force: Boolean(opts.force),
      selectedFunctionIds,
      onProgress: (event) => {
        progress?.update(`[${event.phase}] ${event.current}/${event.total} ${event.message}`);
      },
    });

    progress.clear();
    await appendLedgerEntry(opts.path, {
      sessionId,
      command: commandName,
      phase: 'generate',
      status: 'completed',
      message: `Generated ${result.registeredToolNames.length} tool(s) in ${opts.out}`,
    }).catch(() => undefined);

    if (format === 'json') {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    printSuccess('MCP server project generated and validated.');
    console.log(formatGenerationReport(result));
  } catch (err) {
    progress?.clear();
    const message = redactSecret(err instanceof Error ? err.message : String(err));
    await appendLedgerEntry(opts.path, {
      sessionId,
      command: commandName,
      phase: 'generate',
      status: 'failed',
      message,
    }).catch(() => undefined);
    printError(message);
    process.exitCode = 1;
  }
}
