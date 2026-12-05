import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Command } from 'commander';
import { AIProviderNameSchema, redactSecret } from '@codeforge/ai-engine';
import { ScanInterruptedError, parseDurationToMs, scanProject } from '@codeforge/core';
import { CODEFORGE_DIR, appendLedgerEntry } from '@codeforge/shared';
import { parseLanguageOption, parseOutputFormat } from '../config/cli-options.js';
import { createProgressReporter, printError } from '../ui/formatter.js';
import { runGenerateCommand, type GenerateCommandOptions } from './generate.js';

interface BuildCommandOptions extends Omit<GenerateCommandOptions, 'out'> {
  out?: string;
  language?: string;
  discover?: boolean;
  resume?: boolean;
  maxTime?: string;
  local?: boolean;
  verbose?: boolean;
}

export function registerBuildCommand(program: Command): void {
  program
    .command('build')
    .description('Scan a codebase and generate an MCP server in one step')
    .option('-p, --path <dir>', 'Source project root directory', '.')
    .option('--out <dir>', 'Output directory for generated MCP server')
    .option('-l, --language <lang>', 'Filter language(s): typescript, python, go, java, rust, csharp')
    .option('--discover', 'Incremental discovery scan using surface cache', false)
    .option('--resume', 'Resume an interrupted or partial scan from surface cache', false)
    .option('--max-time <duration>', 'Maximum scan duration (e.g. 500ms, 10s, 5m) before saving checkpoint')
    .option('--local', 'Run generation locally with configured AI provider', false)
    .option('--transport <type>', 'MCP transport: stdio', 'stdio')
    .option('--include-high-risk', 'Explicitly include high-risk tools (excluded by default)', false)
    .option('--ai', 'Enable AI semantic enrichment during generation', false)
    .option('--smart-names', 'Use AI enrichment to generate descriptive tool names and summaries', false)
    .option('--provider <name>', `AI provider: ${AIProviderNameSchema.options.join(' | ')}`)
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
    .option('--yes', 'Confirm generation without interactive prompt (for CI/non-interactive use)', false)
    .option('-f, --force', 'Overwrite existing output directory', false)
    .option('-v, --verbose', 'Enable verbose output and warnings', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: BuildCommandOptions) => {
      const sessionId = randomUUID().slice(0, 8);
      let progress: ReturnType<typeof createProgressReporter> | undefined;

      try {
        const format = parseOutputFormat(opts.output);
        progress = createProgressReporter(format === 'text');
        const languages = parseLanguageOption(opts.language);
        const maxTimeMs = opts.maxTime ? parseDurationToMs(opts.maxTime) : undefined;
        const outDir = opts.out ?? path.join(opts.path, CODEFORGE_DIR, 'mcp-server');

        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'build',
          phase: 'scan',
          status: 'started',
          message: opts.resume ? 'Resuming build scan' : opts.discover ? 'Incremental discovery' : 'Scanning project',
        }).catch(() => undefined);

        await scanProject({
          projectRoot: opts.path,
          languages,
          discover: Boolean(opts.discover),
          resume: Boolean(opts.resume),
          maxTimeMs,
          verbose: Boolean(opts.verbose),
          onProgress: (event) => {
            progress?.update(`[${event.phase}] ${event.current}/${event.total} ${event.message}`);
          },
        });

        progress.clear();
        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'build',
          phase: 'scan',
          status: 'completed',
        }).catch(() => undefined);

        await runGenerateCommand(
          {
            ...opts,
            out: outDir,
          },
          'build',
        );
      } catch (err) {
        progress?.clear();
        if (err instanceof ScanInterruptedError) {
          await appendLedgerEntry(opts.path, {
            sessionId,
            command: 'build',
            phase: 'scan',
            status: 'paused',
            message: err.message,
          }).catch(() => undefined);
          printError(
            `${err.message} (completed=${err.completedCount}, pending=${err.pendingCount}, cache=${err.surfaceCachePath})`,
          );
          process.exitCode = 1;
          return;
        }
        const message = redactSecret(err instanceof Error ? err.message : String(err));
        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'build',
          phase: 'scan',
          status: 'failed',
          message,
        }).catch(() => undefined);
        printError(message);
        process.exitCode = 1;
      }
    });
}
