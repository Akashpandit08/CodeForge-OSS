import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { OsCredentialStore, type KeyringEntryFactory } from '@omneaxa/ai-engine';
import { createDefaultConfig, loadConfig, saveConfig } from '@omneaxa/shared';
import {
  checkLatestCliVersion,
  detectCliInstallation,
} from '../apps/cli/src/commands/lifecycle.js';

const execFileAsync = promisify(execFile);
const CLI_ENTRY = path.resolve(process.cwd(), 'apps/cli/dist/index.js');

describe('Milestone 5 — Config, Key Lifecycle, Update & Uninstall', () => {
  it('supports config set, get, show, and reset with schema validation and secret refusal', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m5-cfg-'));
    try {
      const initial = createDefaultConfig('cfg-demo');
      await saveConfig(tmpProj, initial);

      // Set valid config key
      await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'config',
        'set',
        'ai.provider',
        'ollama',
        '--path',
        tmpProj,
      ]);

      const { stdout: got } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'config',
        'get',
        'ai.provider',
        '--path',
        tmpProj,
      ]);
      expect(got.trim()).toBe('ollama');

      // Show config includes precedence and preserves projectName
      const { stdout: shown } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'config',
        'show',
        '--path',
        tmpProj,
        '-o',
        'json',
      ]);
      const parsedShow = JSON.parse(shown) as {
        precedence: string[];
        projectConfig: { projectName: string; ai?: { provider: string } };
      };
      expect(parsedShow.precedence).toHaveLength(4);
      expect(parsedShow.projectConfig.projectName).toBe('cfg-demo');
      expect(parsedShow.projectConfig.ai?.provider).toBe('ollama');

      // Refuse storing raw secrets in JSON config
      let refusedSecret = false;
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'config',
          'set',
          'ai.apiKey',
          'sk-secret-123456',
          '--path',
          tmpProj,
        ]);
      } catch {
        refusedSecret = true;
      }
      expect(refusedSecret).toBe(true);
      const rawCfg = await readFile(path.join(tmpProj, '.codeforge', 'config.json'), 'utf8');
      expect(rawCfg).not.toContain('sk-secret-123456');

      // Refuse invalid schema value
      let refusedInvalid = false;
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'config',
          'set',
          'ai.provider',
          'nonexistent-provider',
          '--path',
          tmpProj,
        ]);
      } catch {
        refusedInvalid = true;
      }
      expect(refusedInvalid).toBe(true);

      // Reset requires --yes and preserves projectName
      let failedResetNoYes = false;
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'config',
          'reset',
          '--path',
          tmpProj,
        ]);
      } catch {
        failedResetNoYes = true;
      }
      expect(failedResetNoYes).toBe(true);

      await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'config',
        'reset',
        '--path',
        tmpProj,
        '--yes',
      ]);
      const afterReset = await loadConfig(tmpProj);
      expect(afterReset?.projectName).toBe('cfg-demo');
      expect(afterReset?.ai).toBeUndefined();
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('lists and checks provider keys without exposing raw credentials', async () => {
    const { stdout } = await execFileAsync(process.execPath, [
      CLI_ENTRY,
      'config',
      'keys',
      'list',
      '-o',
      'json',
    ]);
    const list = JSON.parse(stdout) as Array<{ provider: string; configured: boolean }>;
    expect(list.length).toBe(10);
    expect(list.some((item) => item.provider === 'bedrock')).toBe(true);
    expect(list.some((item) => item.provider === 'vertex')).toBe(true);

    let missingCheckFailed = false;
    try {
      await execFileAsync(
        process.execPath,
        [CLI_ENTRY, 'config', 'keys', 'check', '--provider', 'openai'],
        { env: { ...process.env, OPENAI_API_KEY: '' } },
      );
    } catch {
      missingCheckFailed = true;
    }
    expect(missingCheckFailed).toBe(true);
  });

  it('detects installation methods and handles update --check and unsupported self-update safely', async () => {
    const sourceInfo = detectCliInstallation(CLI_ENTRY);
    expect(sourceInfo.method).toBe('source-workspace');
    expect(sourceInfo.supportsSelfUpdate).toBe(false);

    const npmInfo = detectCliInstallation('/usr/local/lib/node_modules/@omneaxa/codeforge-cli/dist/index.js');
    expect(npmInfo.method).toBe('npm-global');
    expect(npmInfo.supportsSelfUpdate).toBe(true);

    const pnpmInfo = detectCliInstallation('/home/user/.local/share/pnpm/global/5/.pnpm/@codeforge+cli/node_modules/@omneaxa/codeforge-cli/dist/index.js');
    expect(pnpmInfo.method).toBe('pnpm-global');
    expect(pnpmInfo.supportsSelfUpdate).toBe(true);

    const unpublished = await checkLatestCliVersion(
      vi.fn().mockResolvedValue(new Response('Not found', { status: 404 })) as unknown as typeof fetch,
    );
    expect(unpublished.status).toBe('unpublished');
    expect(unpublished.updateAvailable).toBe(false);

    const updateAvailable = await checkLatestCliVersion(
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ version: '99.0.0' }), { status: 200 }),
      ) as unknown as typeof fetch,
    );
    expect(updateAvailable.status).toBe('update_available');
    expect(updateAvailable.latestVersion).toBe('99.0.0');

    const offline = await checkLatestCliVersion(
      vi.fn().mockRejectedValue(new Error('ENOTFOUND registry.npmjs.org')) as unknown as typeof fetch,
    );
    expect(offline.status).toBe('offline_or_error');

    // Source workspace update without --check must refuse self-update cleanly
    let updateRefused = false;
    let updateErr = '';
    try {
      await execFileAsync(process.execPath, [CLI_ENTRY, 'update', '--yes']);
    } catch (err) {
      updateRefused = true;
      const e = err as { stdout?: string; stderr?: string; message?: string };
      updateErr = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
    }
    expect(updateRefused).toBe(true);
    expect(updateErr).toContain('git pull');
  });

  it('requires confirmation on uninstall and preserves user projects and source checkout', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m5-keep-'));
    try {
      await writeFile(path.join(tmpProj, 'app.ts'), 'export const x = 1;\n', 'utf8');

      // Requires --yes in non-interactive mode
      let uninstallNeedsYes = false;
      try {
        await execFileAsync(process.execPath, [CLI_ENTRY, 'uninstall']);
      } catch {
        uninstallNeedsYes = true;
      }
      expect(uninstallNeedsYes).toBe(true);

      // Dry-run reports retained user projects & source workspace
      const { stdout: dryOut } = await execFileAsync(process.execPath, [
        CLI_ENTRY,
        'uninstall',
        '--dry-run',
        '-o',
        'json',
      ]);
      const dryJson = JSON.parse(dryOut) as {
        dryRun: boolean;
        retained: string[];
      };
      expect(dryJson.dryRun).toBe(true);
      expect(dryJson.retained.some((r) => r.includes('user project'))).toBe(true);

      // User project file remains untouched
      expect(await readFile(path.join(tmpProj, 'app.ts'), 'utf8')).toContain('export const x = 1');
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('rejects prototype-pollution config keys, invalid registry semver, unknown installs, and isolates provider keys', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-m5-sec-'));
    try {
      await saveConfig(tmpProj, createDefaultConfig('sec-demo'));

      let protoRejected = false;
      try {
        await execFileAsync(process.execPath, [
          CLI_ENTRY,
          'config',
          'set',
          '__proto__.polluted',
          'true',
          '--path',
          tmpProj,
        ]);
      } catch {
        protoRejected = true;
      }
      expect(protoRejected).toBe(true);

      const unknownInfo = detectCliInstallation('/tmp/custom-unknown-dir/codeforge');
      expect(unknownInfo.method).toBe('unknown');
      expect(unknownInfo.supportsSelfUpdate).toBe(false);

      const badSemver = await checkLatestCliVersion(
        vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ version: '1.0.0; rm -rf /' }), { status: 200 }),
        ) as unknown as typeof fetch,
      );
      expect(badSemver.status).toBe('offline_or_error');
      expect(badSemver.updateAvailable).toBe(false);

      // Keyring provider and scope isolation
      const map = new Map<string, string>();
      const factory: KeyringEntryFactory = (service, account) => ({
        setPassword: (pw) => map.set(`${service}::${account}`, pw),
        getPassword: () => map.get(`${service}::${account}`) ?? null,
        deletePassword: () => map.delete(`${service}::${account}`),
      });
      const store = new OsCredentialStore(factory);
      store.saveApiKey('openai', 'sk-openai-global-1', { scope: 'global' });
      store.saveApiKey('anthropic', 'sk-ant-global-1', { scope: 'global' });
      store.saveApiKey('openai', 'sk-openai-proj-1', { scope: 'project', projectRoot: tmpProj });

      store.deleteApiKey('openai', { scope: 'global' });
      expect(store.getApiKey('openai', { scope: 'global' })).toBeNull();
      expect(store.getApiKey('anthropic', { scope: 'global' })).toBe('sk-ant-global-1');
      expect(store.getApiKey('openai', { scope: 'project', projectRoot: tmpProj })).toBe(
        'sk-openai-proj-1',
      );
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });
});
