import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { promisify } from 'node:util';
import type { Command } from 'commander';
import {
  AIProviderNameSchema,
  OsCredentialStore,
  redactSecret,
} from '@omneaxa/ai-engine';
import { CODEFORGE_VERSION } from '@omneaxa/core';
import { CODEFORGE_DIR, ConfigError } from '@omneaxa/shared';
import { parseOutputFormat } from '../config/cli-options.js';
import { printError, printSuccess } from '../ui/formatter.js';

const execFileAsync = promisify(execFile);
const CLI_PACKAGE_NAME = '@omneaxa/codeforge-cli';

export type CliInstallationMethod =
  | 'source-workspace'
  | 'pnpm-global'
  | 'npm-global'
  | 'unknown';

export interface CliInstallationInfo {
  method: CliInstallationMethod;
  entryPath: string;
  workspaceRoot?: string;
  packageManager?: 'pnpm' | 'npm';
  supportsSelfUpdate: boolean;
  manualUpdateGuidance: string;
}

export function detectCliInstallation(
  entryPath: string = process.argv[1] ?? '',
): CliInstallationInfo {
  const rawResolved = path.resolve(entryPath || process.cwd());
  let resolved = rawResolved;
  try {
    resolved = realpathSync(rawResolved);
  } catch {
    // Keep rawResolved when testing synthetic paths that do not exist on disk
  }
  const normalized = resolved.replace(/\\/g, '/').toLowerCase();

  // Walk upward to see if running inside a CodeForge source monorepo
  let dir = path.dirname(resolved);
  for (let i = 0; i < 6; i += 1) {
    if (
      existsSync(path.join(dir, 'pnpm-workspace.yaml')) &&
      existsSync(path.join(dir, 'apps', 'cli', 'package.json'))
    ) {
      return {
        method: 'source-workspace',
        entryPath: resolved,
        workspaceRoot: dir,
        packageManager: 'pnpm',
        supportsSelfUpdate: false,
        manualUpdateGuidance:
          'Running from a local source checkout. Update safely via: git pull && pnpm install && pnpm build',
      };
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  if (normalized.includes('/.pnpm/') || normalized.includes('/pnpm/global/')) {
    return {
      method: 'pnpm-global',
      entryPath: resolved,
      packageManager: 'pnpm',
      supportsSelfUpdate: true,
      manualUpdateGuidance: `Run: pnpm add -g ${CLI_PACKAGE_NAME}@latest`,
    };
  }

  if (normalized.includes('/node_modules/@omneaxa/codeforge-cli/')) {
    return {
      method: 'npm-global',
      entryPath: resolved,
      packageManager: 'npm',
      supportsSelfUpdate: true,
      manualUpdateGuidance: `Run: npm install -g ${CLI_PACKAGE_NAME}@latest`,
    };
  }

  return {
    method: 'unknown',
    entryPath: resolved,
    supportsSelfUpdate: false,
    manualUpdateGuidance:
      `Unable to determine package manager from "${resolved}". Update manually using your package manager (npm/pnpm) or git checkout.`,
  };
}

export async function checkLatestCliVersion(
  fetchFn: typeof fetch = fetch,
): Promise<{
  currentVersion: string;
  latestVersion?: string;
  updateAvailable: boolean;
  status: 'up_to_date' | 'update_available' | 'unpublished' | 'offline_or_error';
  message: string;
}> {
  try {
    const res = await fetchFn(`https://registry.npmjs.org/${CLI_PACKAGE_NAME}/latest`, {
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) {
      return {
        currentVersion: CODEFORGE_VERSION,
        updateAvailable: false,
        status: 'unpublished',
        message: `${CLI_PACKAGE_NAME} is not published on npmjs.org yet (local version ${CODEFORGE_VERSION}).`,
      };
    }
    if (!res.ok) {
      return {
        currentVersion: CODEFORGE_VERSION,
        updateAvailable: false,
        status: 'offline_or_error',
        message: `Registry check returned HTTP ${res.status}.`,
      };
    }
    const data = (await res.json()) as { version?: string };
    const latestVersion = data.version;
    if (!latestVersion || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(latestVersion)) {
      return {
        currentVersion: CODEFORGE_VERSION,
        updateAvailable: false,
        status: 'offline_or_error',
        message: 'Registry response did not include a valid semver version.',
      };
    }
    const updateAvailable = latestVersion !== CODEFORGE_VERSION;
    return {
      currentVersion: CODEFORGE_VERSION,
      latestVersion,
      updateAvailable,
      status: updateAvailable ? 'update_available' : 'up_to_date',
      message: updateAvailable
        ? `Update available: ${CODEFORGE_VERSION} -> ${latestVersion}`
        : `CodeForge is up to date (${CODEFORGE_VERSION}).`,
    };
  } catch (err) {
    return {
      currentVersion: CODEFORGE_VERSION,
      updateAvailable: false,
      status: 'offline_or_error',
      message: `Unable to reach npm registry (${
        err instanceof Error ? err.message : String(err)
      }).`,
    };
  }
}

async function confirmLifecycleAction(promptText: string, skip?: boolean): Promise<boolean> {
  if (skip) return true;
  if (!process.stdin.isTTY) {
    throw new ConfigError(
      'Confirmation required in non-interactive mode. Re-run with --yes to confirm.',
    );
  }
  const rl = readline.createInterface({ input, output });
  try {
    const answer = (await rl.question(`${promptText} [y/N]: `)).trim().toLowerCase();
    return answer === 'y' || answer === 'yes';
  } finally {
    rl.close();
  }
}

export function registerLifecycleCommands(program: Command): void {
  program
    .command('update')
    .description('Check for CodeForge updates or update a supported global installation')
    .option('--check', 'Check available version without modifying the installation', false)
    .option('--yes', 'Confirm update without prompting', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(async (opts: { check?: boolean; yes?: boolean; output?: string }) => {
      try {
        const format = parseOutputFormat(opts.output);
        const installInfo = detectCliInstallation();
        const versionInfo = await checkLatestCliVersion();

        if (opts.check) {
          const payload = { installation: installInfo, version: versionInfo };
          if (format === 'json') {
            console.log(JSON.stringify(payload, null, 2));
            return;
          }
          console.log(`Current version: ${versionInfo.currentVersion}`);
          console.log(`Install method:  ${installInfo.method}`);
          console.log(`Status:          ${versionInfo.message}`);
          if (!installInfo.supportsSelfUpdate) {
            console.log(`Update path:     ${installInfo.manualUpdateGuidance}`);
          }
          return;
        }

        if (!installInfo.supportsSelfUpdate) {
          throw new ConfigError(
            `Self-update is not supported for "${installInfo.method}" installations. ${installInfo.manualUpdateGuidance}`,
          );
        }

        if (versionInfo.status === 'unpublished' || versionInfo.status === 'offline_or_error') {
          throw new ConfigError(versionInfo.message);
        }

        if (!versionInfo.updateAvailable || !versionInfo.latestVersion) {
          printSuccess(versionInfo.message);
          return;
        }

        const approved = await confirmLifecycleAction(
          `Update ${CLI_PACKAGE_NAME} from ${versionInfo.currentVersion} to ${versionInfo.latestVersion} using ${installInfo.packageManager}?`,
          opts.yes,
        );
        if (!approved) {
          printError('Update cancelled.');
          process.exitCode = 1;
          return;
        }

        const cmd = installInfo.packageManager === 'pnpm' ? 'pnpm' : 'npm';
        const args =
          installInfo.packageManager === 'pnpm'
            ? ['add', '-g', `${CLI_PACKAGE_NAME}@${versionInfo.latestVersion}`]
            : ['install', '-g', `${CLI_PACKAGE_NAME}@${versionInfo.latestVersion}`];

        await execFileAsync(cmd, args);
        printSuccess(`Updated ${CLI_PACKAGE_NAME} to ${versionInfo.latestVersion}.`);
      } catch (err) {
        printError(redactSecret((err as Error).message));
        process.exitCode = 1;
      }
    });

  program
    .command('uninstall')
    .description('Safely uninstall global CodeForge CLI or clean global CodeForge config/credentials (preserves user projects)')
    .option('--yes', 'Confirm uninstall without prompting', false)
    .option('--dry-run', 'Show what would be removed and retained without deleting anything', false)
    .option('--clean-global-config', 'Also remove global ~/.codeforge configuration directory', false)
    .option('--clean-credentials', 'Also remove CodeForge-owned keys from OS credential store', false)
    .option('-o, --output <format>', 'Output format: text | json', 'text')
    .action(
      async (opts: {
        yes?: boolean;
        dryRun?: boolean;
        cleanGlobalConfig?: boolean;
        cleanCredentials?: boolean;
        output?: string;
      }) => {
        try {
          const format = parseOutputFormat(opts.output);
          const installInfo = detectCliInstallation();
          const globalConfigDir = path.join(os.homedir(), CODEFORGE_DIR);

          const plannedRemovals: string[] = [];
          const retained: string[] = [
            'All user project directories and project-level .codeforge/ folders',
            'Unrelated global Node/npm/pnpm packages',
            'Credentials belonging to other applications',
          ];

          if (installInfo.method === 'npm-global' || installInfo.method === 'pnpm-global') {
            plannedRemovals.push(`Global CLI package ${CLI_PACKAGE_NAME} (${installInfo.method})`);
          } else {
            retained.push(
              `Source workspace at ${installInfo.workspaceRoot ?? installInfo.entryPath} (never deleted automatically)`,
            );
          }

          if (opts.cleanGlobalConfig) {
            plannedRemovals.push(`Global CodeForge config directory (${globalConfigDir})`);
          } else {
            retained.push(`Global config directory (${globalConfigDir})`);
          }

          if (opts.cleanCredentials) {
            plannedRemovals.push('CodeForge-owned global API keys in OS credential store');
          } else {
            retained.push('Saved API keys in OS credential store');
          }

          if (opts.dryRun) {
            const summary = {
              dryRun: true,
              installation: installInfo,
              plannedRemovals,
              retained,
            };
            if (format === 'json') {
              console.log(JSON.stringify(summary, null, 2));
              return;
            }
            console.log('Uninstall Dry-Run Summary:');
            console.log(`  Removed:  ${plannedRemovals.join('; ') || 'none'}`);
            console.log(`  Retained: ${retained.join('; ')}`);
            return;
          }

          const approved = await confirmLifecycleAction(
            `Proceed with CodeForge uninstall? Planned removals: ${
              plannedRemovals.join(', ') || 'none (source checkout will be retained)'
            }.`,
            opts.yes,
          );
          if (!approved) {
            printError('Uninstall cancelled.');
            process.exitCode = 1;
            return;
          }

          const removed: string[] = [];

          if (installInfo.method === 'npm-global') {
            await execFileAsync('npm', ['uninstall', '-g', CLI_PACKAGE_NAME]);
            removed.push(`Global npm package ${CLI_PACKAGE_NAME}`);
          } else if (installInfo.method === 'pnpm-global') {
            await execFileAsync('pnpm', ['remove', '-g', CLI_PACKAGE_NAME]);
            removed.push(`Global pnpm package ${CLI_PACKAGE_NAME}`);
          }

          if (opts.cleanGlobalConfig && existsSync(globalConfigDir)) {
            const stat = await lstat(globalConfigDir);
            if (stat.isSymbolicLink()) {
              throw new ConfigError(
                `Refusing to delete symlinked global config path "${globalConfigDir}".`,
              );
            }
            await rm(globalConfigDir, { recursive: true, force: true });
            removed.push(`Global config directory (${globalConfigDir})`);
          }

          if (opts.cleanCredentials) {
            const store = new OsCredentialStore();
            for (const provider of AIProviderNameSchema.options) {
              try {
                if (store.deleteApiKey(provider, { scope: 'global' })) {
                  removed.push(`OS keyring entry global:${provider}`);
                }
              } catch {
                // Keyring unavailable or entry absent
              }
            }
          }

          if (format === 'json') {
            console.log(JSON.stringify({ removed, retained }, null, 2));
            return;
          }

          printSuccess('CodeForge uninstall completed.');
          console.log(`  Removed:  ${removed.join(', ') || 'none (source checkout preserved)'}`);
          console.log(`  Retained: ${retained.join('; ')}`);
        } catch (err) {
          printError(redactSecret((err as Error).message));
          process.exitCode = 1;
        }
      },
    );
}
