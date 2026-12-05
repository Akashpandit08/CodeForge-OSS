import { containsSecretPattern, redactRuntimeText } from './runtime-config.js';
import { RuntimeAuthError } from './runtime-errors.js';
import type { RuntimeAuthType } from './runtime-types.js';

export type HostedTokenProvider = () => Promise<string | undefined> | string | undefined;

export interface HostedCredentialResolverOptions {
  authType: RuntimeAuthType;
  tokenEnvVar?: string;
  tokenProvider?: HostedTokenProvider;
}

export class HostedCredentialResolver {
  private readonly authType: RuntimeAuthType;
  private readonly tokenEnvVar?: string;
  private readonly tokenProvider?: HostedTokenProvider;

  constructor(options: HostedCredentialResolverOptions) {
    this.authType = options.authType;
    this.tokenEnvVar = options.tokenEnvVar;
    this.tokenProvider = options.tokenProvider;
  }

  public async resolveToken(): Promise<string> {
    if (this.authType === 'none') {
      throw new RuntimeAuthError(
        'Hosted mode requires authenticated communication; unauthenticated access is disabled.',
      );
    }

    let rawToken: string | undefined;
    if (this.tokenProvider) {
      rawToken = await this.tokenProvider();
    } else if (this.tokenEnvVar) {
      if (containsSecretPattern(this.tokenEnvVar)) {
        throw new RuntimeAuthError(
          'tokenEnvVar must be an environment variable name, not a literal secret.',
        );
      }
      rawToken = process.env[this.tokenEnvVar];
    }

    if (!rawToken || typeof rawToken !== 'string') {
      throw new RuntimeAuthError(
        `Missing hosted authentication credential${this.tokenEnvVar ? ` in environment variable "${this.tokenEnvVar}"` : ''}.`,
      );
    }

    const trimmed = rawToken.trim();
    if (!trimmed || /\s/.test(trimmed) || trimmed.length < 8) {
      throw new RuntimeAuthError(
        'Malformed hosted authentication credential (empty, whitespace-containing, or too short).',
      );
    }

    return trimmed;
  }

  public async buildAuthHeader(): Promise<{ headerValue: string; secret: string }> {
    const token = await this.resolveToken();
    const headerValue =
      this.authType === 'api_key_env' ? `ApiKey ${token}` : `Bearer ${token}`;
    return { headerValue, secret: token };
  }

  public redact(text: string, secret?: string): string {
    return redactRuntimeText(text, secret ? [secret] : []);
  }
}
