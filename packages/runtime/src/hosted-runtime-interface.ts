import type { Logger } from '@codeforge/shared';
import {
  HostedCredentialResolver,
  type HostedTokenProvider,
} from './hosted-auth.js';
import {
  HostedRuntimeClient,
  createRuntimeId,
  type HostedFetchFn,
  type HostedRetryPolicy,
} from './hosted-client.js';
import type { RuntimeConfig } from './runtime-config.js';
import { RuntimeAuthError, RuntimeConfigError } from './runtime-errors.js';
import { BaseCodeForgeRuntime } from './runtime-interface.js';
import type {
  RuntimeHealthReport,
  RuntimeHealthStatus,
  RuntimeValidationResult,
} from './runtime-types.js';

export interface HostedRuntimeOptions {
  fetchFn?: HostedFetchFn;
  tokenProvider?: HostedTokenProvider;
  userId?: string;
  runtimeId?: string;
  maxResponseBytes?: number;
  retryPolicy?: Partial<HostedRetryPolicy>;
}

export class HostedRuntimeInterface extends BaseCodeForgeRuntime {
  private readonly options: HostedRuntimeOptions;
  private readonly runtimeId: string;
  private credentialResolver: HostedCredentialResolver | null = null;
  private client: HostedRuntimeClient | null = null;

  constructor(
    config: RuntimeConfig,
    logger?: Logger,
    options: HostedRuntimeOptions = {},
  ) {
    if (config.mode !== 'hosted') {
      throw new RuntimeConfigError(
        `HostedRuntimeInterface requires mode="hosted", received "${config.mode}".`,
      );
    }
    super(config, logger);
    this.options = options;
    this.runtimeId = options.runtimeId ?? createRuntimeId();
  }

  protected override isFoundationOnly(): boolean {
    return false;
  }

  public getClient(): HostedRuntimeClient | null {
    return this.client;
  }

  protected getSecurityBoundaries(): string[] {
    return [
      'Connects only to explicitly validated HTTPS hosted endpoints (no plain HTTP).',
      'Source code upload is disabled by default (allowSourceUpload=false).',
      'Requires authenticated communication via environment variable or tokenProvider (never literal secrets).',
      'Pins request origin and disables redirects to prevent credential leakage.',
      'Requires explicit tenantId and projectId for tenant isolation.',
      'Never retries 401/403 auth failures and never silently falls back to local mode.',
    ];
  }

  protected async onInitialize(signal?: AbortSignal): Promise<void> {
    this.assertNotAborted(signal, 'initialize');
    if (!this.config.hosted.endpointUrl) {
      throw new RuntimeConfigError('Hosted mode requires hosted.endpointUrl.');
    }
    if (this.config.auth.type === 'none' || !this.config.auth.tokenEnvVar) {
      throw new RuntimeAuthError(
        'Hosted mode requires authenticated communication (auth.type and auth.tokenEnvVar).',
      );
    }
    if (!this.config.auth.tenantId) {
      throw new RuntimeAuthError('Hosted mode requires auth.tenantId for tenant isolation.');
    }

    this.credentialResolver = new HostedCredentialResolver({
      authType: this.config.auth.type,
      tokenEnvVar: this.config.auth.tokenEnvVar,
      tokenProvider: this.options.tokenProvider,
    });

    this.client = new HostedRuntimeClient({
      endpointUrl: this.config.hosted.endpointUrl,
      tenantContext: {
        tenantId: this.config.auth.tenantId,
        projectId: this.config.projectId,
        runtimeId: this.runtimeId,
        userId: this.options.userId,
      },
      credentialResolver: this.credentialResolver,
      timeoutMs: this.config.timeoutMs,
      maxResponseBytes: this.options.maxResponseBytes,
      retryPolicy: this.options.retryPolicy,
      fetchFn: this.options.fetchFn,
      logger: this.logger,
    });

    this.logger.info(
      `Hosted runtime initialized for tenant "${this.config.auth.tenantId}" (${this.runtimeId}).`,
    );
  }

  protected async onValidate(): Promise<RuntimeValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!this.config.hosted.endpointUrl) {
      errors.push('Missing hosted.endpointUrl.');
    }
    if (this.config.hosted.allowSourceUpload !== false) {
      errors.push('Hosted mode must not enable source code upload by default.');
    }
    if (!this.config.auth.tenantId) {
      errors.push('Missing auth.tenantId for tenant isolation.');
    }

    const tokenVar = this.config.auth.tokenEnvVar;
    if (!tokenVar) {
      errors.push('Missing auth.tokenEnvVar.');
    } else if (!this.options.tokenProvider && !process.env[tokenVar]) {
      warnings.push(
        `Authentication environment variable "${tokenVar}" is not currently set.`,
      );
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }

  protected async onStart(signal?: AbortSignal): Promise<void> {
    this.assertNotAborted(signal, 'start');
    if (!this.client) {
      throw new RuntimeConfigError('Hosted runtime must be initialized before starting.');
    }
    const conn = await this.client.connect(signal);
    this.logger.info(
      `Hosted MCP client connected (protocol=${conn.protocolVersion}, runtimeId=${this.runtimeId}).`,
    );
  }

  protected async onHealthCheck(uptimeMs: number): Promise<RuntimeHealthReport> {
    const connected = Boolean(this.client?.isConnected);
    let status: RuntimeHealthStatus = 'degraded';
    if (this._state === 'running' && connected) status = 'healthy';
    else if (this._state === 'error' || this._state === 'stopped') status = 'unhealthy';

    const tokenConfigured = Boolean(
      this.options.tokenProvider ||
        (this.config.auth.tokenEnvVar && process.env[this.config.auth.tokenEnvVar]),
    );

    return {
      mode: 'hosted',
      state: this._state,
      status,
      checkedAt: new Date().toISOString(),
      uptimeMs,
      details: {
        transport: this.config.transport,
        tenantId: this.config.auth.tenantId ?? 'unset',
        runtimeId: this.runtimeId,
        connected,
        sessionActive: Boolean(this.client?.currentSessionId),
        endpointConfigured: Boolean(this.config.hosted.endpointUrl),
        authTokenEnvConfigured: tokenConfigured,
        allowSourceUpload: false,
        foundationOnly: false,
      },
      warnings: tokenConfigured
        ? []
        : ['Hosted auth token env var is unset; remote connection requires a valid token.'],
    };
  }

  protected async onStop(reason: string): Promise<void> {
    this.logger.info(`Disconnecting hosted runtime: ${reason}`);
    await this.client?.disconnect();
  }

  protected async onDispose(): Promise<void> {
    await this.client?.disconnect();
    this.client = null;
    this.credentialResolver = null;
  }
}
