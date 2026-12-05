import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { analyzeProject } from '@codeforge/core';
import {
  AIProviderError,
  OsCredentialStore,
  maskSecretPrefix,
  resolveApiKeyWithStore,
  resolveStageModelConfig,
  type KeyringEntryFactory,
} from '@codeforge/ai-engine';
import {
  createDefaultConfig,
  loadConfig,
  loadGlobalConfig,
  resetGlobalAIConfig,
  resetProjectAIConfig,
  resolveEffectiveAIConfig,
  saveConfig,
  saveGlobalConfig,
} from '@codeforge/shared';

const execFileAsync = promisify(execFile);

function createInMemoryKeyringFactory(): KeyringEntryFactory {
  const map = new Map<string, string>();
  return (service, account) => {
    const key = `${service}::${account}`;
    return {
      setPassword(password: string) {
        map.set(key, password);
      },
      getPassword() {
        return map.get(key) ?? null;
      },
      deletePassword() {
        return map.delete(key);
      },
    };
  };
}

describe('Milestone 2 — Advanced Model Management', () => {
  it('enforces precedence: CLI -> project -> global -> default', async () => {
    const tmpHome = await mkdtemp(path.join(os.tmpdir(), 'cf-home-'));
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-proj-'));
    try {
      await saveGlobalConfig(
        {
          ai: {
            provider: 'openai',
            model: 'gpt-4o-mini',
            models: { triage: 'gpt-4o-mini', generate: 'gpt-4o' },
          },
        },
        tmpHome,
      );

      const projCfg = createDefaultConfig('demo');
      projCfg.ai = {
        provider: 'groq',
        model: 'llama-3.3-70b-versatile',
        models: { triage: 'llama-3.1-8b-instant' },
      };
      await saveConfig(tmpProj, projCfg);

      const loadedProj = await loadConfig(tmpProj);
      const loadedGlob = await loadGlobalConfig(tmpHome);

      const fromProject = resolveEffectiveAIConfig({
        projectConfig: loadedProj,
        globalConfig: loadedGlob,
      });
      expect(fromProject.source).toBe('project');
      expect(fromProject.provider).toBe('groq');
      expect(fromProject.model).toBe('llama-3.3-70b-versatile');

      const fromCli = resolveEffectiveAIConfig({
        cli: { provider: 'anthropic', model: 'claude-3-5-sonnet-latest' },
        projectConfig: loadedProj,
        globalConfig: loadedGlob,
      });
      expect(fromCli.source).toBe('cli');
      expect(fromCli.provider).toBe('anthropic');
      expect(fromCli.model).toBe('claude-3-5-sonnet-latest');

      const onlyGlobal = resolveEffectiveAIConfig({
        projectConfig: createDefaultConfig('no-ai'),
        globalConfig: loadedGlob,
      });
      expect(onlyGlobal.source).toBe('global');
      expect(onlyGlobal.provider).toBe('openai');
    } finally {
      await rm(tmpHome, { recursive: true, force: true });
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('resolves per-stage models (triage, generate, verify) with single-model fallback', () => {
    const effective = resolveEffectiveAIConfig({
      projectConfig: {
        ...createDefaultConfig('stage-test'),
        ai: {
          provider: 'groq',
          model: 'llama-3.3-70b-versatile',
          models: {
            triage: 'llama-3.1-8b-instant',
            verify: { provider: 'openai', model: 'gpt-4o-mini' },
          },
        },
      },
    });

    const triage = resolveStageModelConfig('triage', effective);
    const generate = resolveStageModelConfig('generate', effective);
    const verify = resolveStageModelConfig('verify', effective);

    expect(triage.provider).toBe('groq');
    expect(triage.model).toBe('llama-3.1-8b-instant');
    expect(triage.isStageOverride).toBe(true);

    expect(generate.provider).toBe('groq');
    expect(generate.model).toBe('llama-3.3-70b-versatile');
    expect(generate.isStageOverride).toBe(false);

    expect(verify.provider).toBe('openai');
    expect(verify.model).toBe('gpt-4o-mini');
    expect(verify.isStageOverride).toBe(true);
  });

  it('resets project and global AI config without deleting unrelated settings', async () => {
    const tmpHome = await mkdtemp(path.join(os.tmpdir(), 'cf-reset-home-'));
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-reset-proj-'));
    try {
      await saveGlobalConfig({ ai: { provider: 'openai', model: 'gpt-4o' } }, tmpHome);
      const proj = createDefaultConfig('preserve-me');
      proj.languages = ['typescript'];
      proj.ai = { provider: 'groq', model: 'llama-3.3-70b-versatile' };
      await saveConfig(tmpProj, proj);

      expect(await resetProjectAIConfig(tmpProj)).toBe(true);
      const afterProj = await loadConfig(tmpProj);
      expect(afterProj?.projectName).toBe('preserve-me');
      expect(afterProj?.languages).toEqual(['typescript']);
      expect(afterProj?.ai).toBeUndefined();

      expect(await resetGlobalAIConfig(tmpHome)).toBe(true);
      const afterGlob = await loadGlobalConfig(tmpHome);
      expect(afterGlob?.ai).toBeUndefined();
    } finally {
      await rm(tmpHome, { recursive: true, force: true });
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('requires --yes for non-interactive CLI model reset and succeeds with --yes', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-cli-reset-'));
    const cliEntry = path.resolve(process.cwd(), 'apps/cli/dist/index.js');
    try {
      const proj = createDefaultConfig('cli-reset-demo');
      proj.ai = { provider: 'ollama', model: 'llama3.2' };
      await saveConfig(tmpProj, proj);

      let failedWithoutYes = false;
      try {
        await execFileAsync(process.execPath, [cliEntry, 'model', 'reset', '--path', tmpProj]);
      } catch {
        failedWithoutYes = true;
      }
      expect(failedWithoutYes).toBe(true);
      expect((await loadConfig(tmpProj))?.ai?.provider).toBe('ollama');

      await execFileAsync(process.execPath, [cliEntry, 'model', 'reset', '--path', tmpProj, '--yes']);
      const reloaded = await loadConfig(tmpProj);
      expect(reloaded?.projectName).toBe('cli-reset-demo');
      expect(reloaded?.ai).toBeUndefined();
    } finally {
      await rm(tmpProj, { recursive: true, force: true });
    }
  });

  it('stores, retrieves, deletes, and prioritizes OS keyring credentials with redaction', () => {
    const store = new OsCredentialStore(createInMemoryKeyringFactory());
    const secret = 'sk-supersecret-1234567890';
    const saved = store.saveApiKey('openai', secret, { scope: 'global' });
    expect(saved.masked).toBe(maskSecretPrefix(secret));
    expect(saved.masked).not.toContain('supersecret');

    expect(store.getApiKey('openai', { scope: 'global' })).toBe(secret);

    const fromEnv = resolveApiKeyWithStore({
      provider: 'openai',
      envVarName: 'OPENAI_API_KEY',
      env: { OPENAI_API_KEY: 'sk-env-wins-999' },
      store,
    });
    expect(fromEnv.source).toBe('env');
    expect(fromEnv.apiKey).toBe('sk-env-wins-999');

    const fromKeyring = resolveApiKeyWithStore({
      provider: 'openai',
      envVarName: 'OPENAI_API_KEY',
      env: {},
      store,
    });
    expect(fromKeyring.source).toBe('keyring_global');
    expect(fromKeyring.apiKey).toBe(secret);

    expect(store.deleteApiKey('openai', { scope: 'global' })).toBe(true);
    expect(store.getApiKey('openai', { scope: 'global' })).toBeNull();
  });

  it('fails clearly without plaintext fallback when OS credential store is unavailable', () => {
    const brokenStore = new OsCredentialStore(() => {
      throw new Error('D-Bus Secret Service unavailable for sk-leaked-token-9999');
    });

    expect(() =>
      brokenStore.saveApiKey('openai', 'sk-leaked-token-9999', { scope: 'global' }),
    ).toThrowError(AIProviderError);

    try {
      brokenStore.saveApiKey('openai', 'sk-leaked-token-9999', { scope: 'global' });
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('will not fall back to plaintext storage');
      expect(msg).not.toContain('sk-leaked-token-9999');
    }

    expect(() => brokenStore.saveApiKey('bedrock', 'unused')).toThrow(/native cloud credentials/i);
  });

  it('never writes raw API keys to JSON config and verifies verify-stage model is invoked in analyzeProject', async () => {
    const tmpProj = await mkdtemp(path.join(os.tmpdir(), 'cf-verify-stage-'));
    const verifyRequests: Array<{ model?: string; body: string }> = [];

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c as Buffer));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(body) as { model?: string };
        verifyRequests.push({ model: parsed.model, body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    verified: true,
                    warnings: [],
                    notes: 'verified by local test server',
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    const prevBaseUrl = process.env.OPENAI_COMPATIBLE_BASE_URL;
    process.env.OPENAI_COMPATIBLE_BASE_URL = `http://127.0.0.1:${address.port}/v1`;

    try {
      await writeFile(
        path.join(tmpProj, 'math.ts'),
        'export function addNumbers(a: number, b: number): number { return a + b; }\n',
        'utf8',
      );
      const cfg = createDefaultConfig('verify-stage-proj');
      cfg.ai = {
        provider: 'mock',
        model: 'mock-gen-v1',
        models: {
          verify: {
            provider: 'openai-compatible',
            model: 'verify-stage-model-x',
          },
        },
        hasSavedKey: true,
      };
      await saveConfig(tmpProj, cfg);

      const rawConfig = await readFile(path.join(tmpProj, '.codeforge', 'config.json'), 'utf8');
      expect(rawConfig).not.toContain('sk-');

      const result = await analyzeProject({
        projectRoot: tmpProj,
        ai: true,
        saveManifest: false,
      });

      expect(result.aiExecuted).toBe(true);
      expect(verifyRequests).toHaveLength(1);
      expect(verifyRequests[0]?.model).toBe('verify-stage-model-x');
      expect(verifyRequests[0]?.body).toContain('add_numbers');
    } finally {
      if (prevBaseUrl === undefined) {
        delete process.env.OPENAI_COMPATIBLE_BASE_URL;
      } else {
        process.env.OPENAI_COMPATIBLE_BASE_URL = prevBaseUrl;
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(tmpProj, { recursive: true, force: true });
    }
  });
});
