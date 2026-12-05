import { randomUUID } from 'node:crypto';
import type { Command } from 'commander';
import { ScanInterruptedError, parseDurationToMs, scanProject } from '@codeforge/core';
import { appendLedgerEntry } from '@codeforge/shared';
import { parseLanguageOption, parseOutputFormat } from '../config/cli-options.js';
import {
  createProgressReporter,
  formatScanSummary,
  printError,
  printSuccess,
} from '../ui/formatter.js';

interface ScanCommandOptions {
  path: string;
  language?: string;
  discover?: boolean;
  resume?: boolean;
  verifyContent?: boolean;
  maxTime?: string;
  verbose?: boolean;
  output?: string;
}

export function registerScanCommand(program: Command): void {
  program
    .command('scan')
    .description('Scan a software project and generate .codeforge/manifest.json')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-l, --language <lang>', 'Filter language(s): typescript, python, go, java, rust, csharp')
    .option('--discover', 'Incremental discovery scan using surface cache', false)
    .option('--resume', 'Resume an interrupted or partial scan from surface cache', false)
    .option('--verify-content', 'Re-read and SHA-256 hash all files instead of trusting mtime/size metadata', false)
    .option('--max-time <duration>', 'Maximum scan duration (e.g. 500ms, 10s, 5m) before saving checkpoint')
    .option('-v, --verbose', 'Enable verbose output and warnings', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: ScanCommandOptions) => {
      let progress: ReturnType<typeof createProgressReporter> | undefined;
      const sessionId = randomUUID().slice(0, 8);

      try {
        const format = parseOutputFormat(opts.output);
        progress = createProgressReporter(format === 'text');
        const languages = parseLanguageOption(opts.language);
        const maxTimeMs = opts.maxTime ? parseDurationToMs(opts.maxTime) : undefined;
        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'scan',
          phase: 'scan',
          status: 'started',
          message: opts.resume ? 'Resuming scan' : opts.discover ? 'Incremental discovery scan' : 'Full scan',
        }).catch(() => undefined);
        const result = await scanProject({
          projectRoot: opts.path,
          languages,
          discover: Boolean(opts.discover),
          resume: Boolean(opts.resume),
          verifyContent: Boolean(opts.verifyContent),
          maxTimeMs,
          verbose: Boolean(opts.verbose),
          onProgress: (event) => {
            progress?.update(`[${event.phase}] ${event.current}/${event.total} ${event.message}`);
          },
        });

        progress.clear();
        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'scan',
          phase: 'scan',
          status: 'completed',
          message: `Scanned ${result.manifest.files.length} file(s)`,
        }).catch(() => undefined);

        if (format === 'json') {
          console.log(JSON.stringify(result.manifest, null, 2));
          return;
        }

        printSuccess('Project scan completed.');
        console.log(formatScanSummary(result, Boolean(opts.verbose)));
        if (result.surfaceCachePath) {
          console.log(
            `Surface Cache:   ${result.surfaceCachePath} (reused=${result.cacheStats?.reusedFiles ?? 0}, reparsed=${result.cacheStats?.reparsedFiles ?? 0}, deleted=${result.cacheStats?.deletedFiles ?? 0})`,
          );
        }
      } catch (err) {
        progress?.clear();
        if (err instanceof ScanInterruptedError) {
          await appendLedgerEntry(opts.path, {
            sessionId,
            command: 'scan',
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
        await appendLedgerEntry(opts.path, {
          sessionId,
          command: 'scan',
          phase: 'scan',
          status: 'failed',
          message: err instanceof Error ? err.message : String(err),
        }).catch(() => undefined);
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
