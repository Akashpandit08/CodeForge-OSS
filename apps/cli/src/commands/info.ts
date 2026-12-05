import type { Command } from 'commander';
import { getProjectInfo } from '@codeforge/core';
import { parseOutputFormat } from '../config/cli-options.js';
import { formatProjectInfo, printError } from '../ui/formatter.js';

interface InfoCommandOptions {
  path: string;
  output?: string;
}

export function registerInfoCommand(program: Command): void {
  program
    .command('info')
    .description('Display CodeForge project metadata and last scan summary')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: InfoCommandOptions) => {
      try {
        const format = parseOutputFormat(opts.output);
        const info = await getProjectInfo(opts.path);

        if (format === 'json') {
          console.log(JSON.stringify(info, null, 2));
          return;
        }

        console.log(formatProjectInfo(info));
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
