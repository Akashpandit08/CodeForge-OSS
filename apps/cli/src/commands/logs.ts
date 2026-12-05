import path from 'node:path';
import type { Command } from 'commander';
import { readLedgerEntries } from '@codeforge/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError } from '../ui/formatter.js';

export function registerLogsCommand(program: Command): void {
  program
    .command('logs')
    .description('Display append-only scan and build session logs from .codeforge/ledger.jsonl')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-n, --limit <count>', 'Maximum number of entries to display', '50')
    .option('--session <id>', 'Filter by session ID')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(
      async (opts: { path: string; limit: string; session?: string; output?: string }) => {
        try {
          const format = parseOutputFormat(opts.output);
          const limit = Math.max(1, Number.parseInt(opts.limit, 10) || 50);
          const projectRoot = path.resolve(opts.path);
          const entries = await readLedgerEntries(projectRoot, {
            limit,
            sessionId: opts.session,
          });

          if (format === 'json') {
            console.log(JSON.stringify(entries, null, 2));
            return;
          }

          if (entries.length === 0) {
            console.log('No session ledger entries found in .codeforge/ledger.jsonl.');
            return;
          }

          for (const entry of entries) {
            const msg = entry.message ? ` — ${entry.message}` : '';
            console.log(
              `[${entry.timestamp}] (${entry.sessionId}) ${entry.command}/${entry.phase} [${entry.status}]${msg}`,
            );
          }
        } catch (err) {
          printError(err instanceof Error ? err.message : String(err));
          process.exitCode = 1;
        }
      },
    );
}
