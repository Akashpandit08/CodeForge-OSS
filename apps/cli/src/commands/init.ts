import type { Command } from 'commander';
import { initProject } from '@codeforge/core';
import { printError, printSuccess, printWarning } from '../ui/formatter.js';

interface InitCommandOptions {
  path: string;
  name?: string;
  force?: boolean;
}

export function registerInitCommand(program: Command): void {
  program
    .command('init')
    .description('Initialize CodeForge in a project directory')
    .option('-p, --path <dir>', 'Project root directory', '.')
    .option('-n, --name <name>', 'Override detected project name')
    .option('-f, --force', 'Overwrite existing CodeForge configuration', false)
    .action(async (opts: InitCommandOptions) => {
      try {
        const result = await initProject({
          projectRoot: opts.path,
          projectName: opts.name,
          force: opts.force,
        });

        if (result.alreadyInitialized) {
          printWarning(
            `CodeForge is already initialized in ${result.projectRoot} (${result.configPath}). Use --force to reinitialize.`,
          );
          return;
        }

        printSuccess(`Initialized CodeForge for "${result.projectName}"`);
        console.log(`  Config:   ${result.configPath}`);
        console.log(`  Metadata: ${result.metadataPath}`);
      } catch (err) {
        printError(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
      }
    });
}
