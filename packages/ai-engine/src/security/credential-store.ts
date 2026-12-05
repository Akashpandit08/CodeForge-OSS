import { createHash } from 'node:crypto';
import { Entry } from '@napi-rs/keyring';
import type { AIProviderName } from '../types.js';
import { AIProviderError, redactSecret } from '../providers/provider.interface.js';

export const CODEFORGE_KEYRING_SERVICE = 'codeforge-ai';

export interface KeyringEntryLike {
  setPassword(password: string): void;
  getPassword(): string | null;
  deletePassword(): boolean;
}

export type KeyringEntryFactory = (service: string, account: string) => KeyringEntryLike;

const defaultEntryFactory: KeyringEntryFactory = (service, account) =>
  new Entry(service, account);

export interface CredentialScope {
  scope: 'global' | 'project';
  projectRoot?: string;
}

export function formatCredentialAccount(
  provider: AIProviderName,
  scope: CredentialScope,
): string {
  if (scope.scope === 'global') {
    return `global:${provider}`;
  }
  const root = scope.projectRoot ?? process.cwd();
  const hash = createHash('sha256').update(root).digest('hex').slice(0, 12);
  return `project:${hash}:${provider}`;
}

export function maskSecretPrefix(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 6) return '***';
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-2)}`;
}

export function assertSaveKeySupported(provider: AIProviderName): void {
  if (provider === 'mock') {
    throw new AIProviderError({
      message: 'Provider "mock" does not use an API key.',
      provider,
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }
  if (provider === 'bedrock' || provider === 'vertex') {
    throw new AIProviderError({
      message: `Provider "${provider}" uses native cloud credentials (AWS SDK / Google ADC) and does not store static API keys via --save-key.`,
      provider,
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }
}

export class OsCredentialStore {
  private readonly createEntry: KeyringEntryFactory;

  constructor(createEntry: KeyringEntryFactory = defaultEntryFactory) {
    this.createEntry = createEntry;
  }

  saveApiKey(
    provider: AIProviderName,
    apiKey: string,
    scope: CredentialScope = { scope: 'global' },
  ): { account: string; masked: string } {
    assertSaveKeySupported(provider);
    const trimmed = apiKey.trim();
    if (!trimmed) {
      throw new AIProviderError({
        message: 'Cannot save an empty API key.',
        provider,
        errorCode: 'INVALID_REQUEST',
        retryable: false,
      });
    }

    const account = formatCredentialAccount(provider, scope);
    try {
      const entry = this.createEntry(CODEFORGE_KEYRING_SERVICE, account);
      entry.setPassword(trimmed);
      return { account, masked: maskSecretPrefix(trimmed) };
    } catch (err) {
      const safeErr = redactSecret(
        err instanceof Error ? err.message : String(err),
        trimmed,
      );
      throw new AIProviderError({
        message:
          `OS credential store is unavailable (${safeErr}). ` +
          `CodeForge will not fall back to plaintext storage. ` +
          `Set the provider environment variable instead (e.g. OPENAI_API_KEY / ANTHROPIC_API_KEY).`,
        provider,
        errorCode: 'AUTH_ERROR',
        retryable: false,
        cause: err,
      });
    }
  }

  getApiKey(
    provider: AIProviderName,
    scope: CredentialScope = { scope: 'global' },
  ): string | null {
    const account = formatCredentialAccount(provider, scope);
    try {
      const entry = this.createEntry(CODEFORGE_KEYRING_SERVICE, account);
      return entry.getPassword() ?? null;
    } catch (err) {
      const safeErr = redactSecret(err instanceof Error ? err.message : String(err));
      throw new AIProviderError({
        message:
          `Failed to read from OS credential store (${safeErr}). ` +
          `Use environment variables if keyring access is unavailable.`,
        provider,
        errorCode: 'AUTH_ERROR',
        retryable: false,
        cause: err,
      });
    }
  }

  deleteApiKey(
    provider: AIProviderName,
    scope: CredentialScope = { scope: 'global' },
  ): boolean {
    const account = formatCredentialAccount(provider, scope);
    try {
      const entry = this.createEntry(CODEFORGE_KEYRING_SERVICE, account);
      return entry.deletePassword();
    } catch (err) {
      const safeErr = redactSecret(err instanceof Error ? err.message : String(err));
      throw new AIProviderError({
        message: `Failed to remove credential from OS credential store (${safeErr}).`,
        provider,
        errorCode: 'AUTH_ERROR',
        retryable: false,
        cause: err,
      });
    }
  }
}

export function resolveApiKeyWithStore(options: {
  provider: AIProviderName;
  envVarName?: string;
  env?: NodeJS.ProcessEnv;
  projectRoot?: string;
  store?: OsCredentialStore;
}): { apiKey?: string; source: 'env' | 'keyring_project' | 'keyring_global' | 'none' } {
  const env = options.env ?? process.env;
  if (options.envVarName) {
    const fromEnv = env[options.envVarName]?.trim();
    if (fromEnv) {
      return { apiKey: fromEnv, source: 'env' };
    }
  }

  const store = options.store ?? new OsCredentialStore();
  if (options.projectRoot) {
    try {
      const fromProject = store.getApiKey(options.provider, {
        scope: 'project',
        projectRoot: options.projectRoot,
      });
      if (fromProject) {
        return { apiKey: fromProject, source: 'keyring_project' };
      }
    } catch {
      // Keyring unavailable; caller will handle missing required key
    }
  }

  try {
    const fromGlobal = store.getApiKey(options.provider, { scope: 'global' });
    if (fromGlobal) {
      return { apiKey: fromGlobal, source: 'keyring_global' };
    }
  } catch {
    // Keyring unavailable
  }

  return { source: 'none' };
}
