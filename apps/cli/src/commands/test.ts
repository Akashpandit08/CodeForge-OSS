import type { Command } from 'commander';
import { ConfigError } from '@codeforge/shared';
import {
  E2ETestOrchestrator,
  TestSeveritySchema,
  formatE2EReportText,
  type TestSeverity,
} from '@codeforge/testing';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printSuccess } from '../ui/formatter.js';

interface TestCommandOptions {
  path: string;
  generated?: string;
  output?: string;
  concurrency?: string;
  timeout?: string;
  failOn?: string;
  includeHighRisk?: boolean;
  failOnWarning?: boolean;
}

function parsePositiveInt(value: string | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new ConfigError(`${label} must be a positive integer, received "${value}".`);
  }
  return num;
}

function parseSeverity(value: string | undefined): TestSeverity {
  const raw = (value ?? 'low').toLowerCase();
  const parsed = TestSeveritySchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid severity "${value}". Expected one of: info, low, medium, high, critical.`,
    );
  }
  return parsed.data;
}

export function registerTestCommand(program: Command): void {
  program
    .command('test')
    .description('Run offline end-to-end, schema, and adapter tests for a project or generated MCP server')
    .option('-p, --path <dir>', 'Source project root directory to test end-to-end', '.')
    .option('--generated <dir>', 'Existing generated MCP project directory to validate')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .option('--concurrency <n>', 'Maximum concurrent test workers', '4')
    .option('--timeout <ms>', 'Per-test timeout in milliseconds', '5000')
    .option('--fail-on <severity>', 'Fail when defects meet or exceed severity (info|low|medium|high|critical)', 'low')
    .option('--include-high-risk', 'Include high-risk tools in source-project E2E generation', false)
    .option('--fail-on-warning', 'Fail if warnings are emitted', false)
    .action(async (opts: TestCommandOptions) => {
      const controller = new AbortController();
      const onSignal = () => controller.abort();
      process.once('SIGINT', onSignal);
      process.once('SIGTERM', onSignal);

      try {
        const format = parseOutputFormat(opts.output);
        const concurrency = parsePositiveInt(opts.concurrency, '--concurrency');
        const timeoutMs = parsePositiveInt(opts.timeout, '--timeout');
        const severityThreshold = parseSeverity(opts.failOn);

        const orchestrator = new E2ETestOrchestrator();
        const report = await orchestrator.run({
          projectPath: opts.generated ? undefined : opts.path,
          generatedProjectPath: opts.generated,
          includeHighRisk: Boolean(opts.includeHighRisk),
          useMockAi: true,
          concurrency,
          timeoutMs,
          severityThreshold,
          failOnWarning: Boolean(opts.failOnWarning),
          signal: controller.signal,
        });

        if (format === 'json') {
          console.log(JSON.stringify(report, null, 2));
        } else {
          if (report.thresholdExceeded || report.summary.overallStatus !== 'passed') {
            printError('CodeForge test suite reported failures or threshold violations.');
          } else {
            printSuccess('CodeForge test suite passed.');
          }
          console.log(formatE2EReportText(report));
        }

        if (report.thresholdExceeded || report.summary.overallStatus !== 'passed') {
          process.exitCode = 1;
        }
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      } finally {
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
      }
    });
}
