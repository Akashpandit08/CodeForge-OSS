import type { Command } from 'commander';
import { ScanInterruptedError, analyzeProject, parseDurationToMs } from '@codeforge/core';
import { ConfigError } from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import {
  createProgressReporter,
  formatScanSummary,
  printError,
  printSuccess,
} from '../ui/formatter.js';

interface AnalyzeCommandOptions {
  path: string;
  ai?: boolean;
  provider?: string;
  model?: string;
  baseUrl?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  maxCandidates?: string;
  concurrency?: string;
  cache?: boolean;
  discover?: boolean;
  resume?: boolean;
  maxTime?: string;
  allowNetworkUpload?: boolean;
  output?: string;
}

const SUPPORTED_PROVIDERS = [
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
] as const;

type CLIProviderName = (typeof SUPPORTED_PROVIDERS)[number];

function parseProvider(value?: string): CLIProviderName | undefined {
  if (value === undefined) return undefined;
  const raw = value.toLowerCase();
  if ((SUPPORTED_PROVIDERS as readonly string[]).includes(raw)) {
    return raw as CLIProviderName;
  }
  throw new ConfigError(
    `Unsupported AI provider "${value}". Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}.`,
  );
}

function parsePositiveInt(value: string | undefined, flagName: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ConfigError(`${flagName} must be a positive integer.`);
  }
  return parsed;
}

export function registerAnalyzeCommand(program: Command): void {
  program
    .command('analyze')
    .description('Run Phase 1/2 analysis and optional Phase 3 AI enrichment')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('--ai', 'Enable AI semantic analysis and tool description/schema generation', false)
    .option(
      '--provider <name>',
      'AI provider: mock | ollama | openai | anthropic | groq | xai | openrouter | openai-compatible | bedrock | vertex',
    )
    .option('--model <name>', 'Override AI model name')
    .option('--base-url <url>', 'Override provider base URL (e.g. http://localhost:11434/v1)')
    .option('--region <region>', 'Cloud provider region (e.g. us-east-1, us-central1)')
    .option('--project <id>', 'Google Cloud project ID for Vertex AI')
    .option('--aws-profile <name>', 'AWS shared profile name for Bedrock')
    .option('--max-candidates <n>', 'Maximum candidates to analyze with AI')
    .option('--concurrency <n>', 'Concurrent AI requests', '3')
    .option('--cache', 'Use local AI analysis cache (use --no-cache to disable)', true)
    .option('--no-cache', 'Disable AI analysis cache')
    .option('--discover', 'Run incremental discovery scan and persist surface cache without generating MCP files', false)
    .option('--resume', 'Resume an interrupted or partial discovery scan from surface cache', false)
    .option('--max-time <duration>', 'Maximum scan duration (e.g. 500ms, 10s, 5m) before saving checkpoint')
    .option(
      '--allow-network-upload',
      'Explicitly authorize sending bounded code snippets to an external AI provider',
      false,
    )
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: AnalyzeCommandOptions) => {
      let progress: ReturnType<typeof createProgressReporter> | undefined;

      try {
        const format = parseOutputFormat(opts.output);
        const provider = parseProvider(opts.provider);
        const maxCandidates = parsePositiveInt(opts.maxCandidates, '--max-candidates');
        const concurrency = parsePositiveInt(opts.concurrency, '--concurrency');
        const maxTimeMs = opts.maxTime ? parseDurationToMs(opts.maxTime) : undefined;
        progress = createProgressReporter(format === 'text');

        const result = await analyzeProject({
          projectRoot: opts.path,
          ai: Boolean(opts.ai),
          provider,
          model: opts.model,
          baseUrl: opts.baseUrl,
          region: opts.region,
          project: opts.project,
          awsProfile: opts.awsProfile,
          maxCandidates,
          concurrency,
          useCache: opts.cache !== false,
          discover: Boolean(opts.discover),
          resume: Boolean(opts.resume),
          maxTimeMs,
          allowNetworkUpload: Boolean(opts.allowNetworkUpload),
          onProgress: (event) => {
            progress?.update(`[${event.phase}] ${event.current}/${event.total} ${event.message}`);
          },
        });

        progress.clear();

        if (format === 'json') {
          console.log(JSON.stringify(result.manifest, null, 2));
          return;
        }

        printSuccess(
          opts.discover
            ? 'Discovery scan completed and surface cache updated.'
            : result.aiExecuted
              ? 'Project analysis with AI enrichment completed.'
              : 'Deterministic project analysis completed (use --ai to enable AI enrichment).',
        );
        console.log(formatScanSummary(result, false));
        if (result.surfaceCachePath) {
          console.log(
            `Surface Cache:   ${result.surfaceCachePath} (reused=${result.cacheStats?.reusedFiles ?? 0}, reparsed=${result.cacheStats?.reparsedFiles ?? 0}, deleted=${result.cacheStats?.deletedFiles ?? 0})`,
          );
        }
      } catch (err) {
        progress?.clear();
        if (err instanceof ScanInterruptedError) {
          printError(
            `${err.message} (completed=${err.completedCount}, pending=${err.pendingCount}, cache=${err.surfaceCachePath})`,
          );
          process.exitCode = 1;
          return;
        }
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
