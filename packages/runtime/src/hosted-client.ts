import { randomUUID } from 'node:crypto';
import type { Logger } from '@codeforge/shared';
import type { HostedCredentialResolver } from './hosted-auth.js';
import { redactRuntimeText } from './runtime-config.js';
import { RuntimeAuthError, RuntimeConfigError, RuntimeError } from './runtime-errors.js';

export interface HostedHttpResponse {
  ok: boolean;
  status: number;
  headers: {
    get(name: string): string | null;
  };
  text(): Promise<string>;
}

export type HostedFetchFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
    redirect: 'error';
  },
) => Promise<HostedHttpResponse>;

export interface HostedRetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  jitterRatio: number;
}

export interface HostedTenantContext {
  tenantId: string;
  projectId: string;
  runtimeId: string;
  userId?: string;
}

export interface HostedClientOptions {
  endpointUrl: string;
  tenantContext: HostedTenantContext;
  credentialResolver: HostedCredentialResolver;
  timeoutMs: number;
  maxResponseBytes?: number;
  retryPolicy?: Partial<HostedRetryPolicy>;
  fetchFn?: HostedFetchFn;
  logger?: Logger;
}

const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;
const DEFAULT_RETRY_POLICY: HostedRetryPolicy = {
  maxRetries: 2,
  baseDelayMs: 100,
  maxDelayMs: 2_000,
  jitterRatio: 0.2,
};

function isTransientStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function isNonRetryableAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

export class HostedRuntimeClient {
  private readonly endpointUrl: URL;
  private readonly pinnedOrigin: string;
  private readonly tenantContext: HostedTenantContext;
  private readonly credentialResolver: HostedCredentialResolver;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;
  private readonly retryPolicy: HostedRetryPolicy;
  private readonly fetchFn: HostedFetchFn;
  private readonly logger?: Logger;

  private sessionId: string | null = null;
  private connected = false;
  private requestCounter = 0;

  constructor(options: HostedClientOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.endpointUrl);
    } catch {
      throw new RuntimeConfigError(`Invalid hosted endpoint URL "${options.endpointUrl}".`);
    }

    if (parsed.protocol !== 'https:') {
      throw new RuntimeConfigError(
        `Hosted endpoint must use https:// (received "${parsed.protocol}").`,
      );
    }
    if (!options.tenantContext.tenantId || !options.tenantContext.projectId) {
      throw new RuntimeConfigError('Hosted client requires non-empty tenantId and projectId.');
    }

    this.endpointUrl = parsed;
    this.pinnedOrigin = parsed.origin;
    this.tenantContext = options.tenantContext;
    this.credentialResolver = options.credentialResolver;
    this.timeoutMs = options.timeoutMs;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
    this.retryPolicy = { ...DEFAULT_RETRY_POLICY, ...options.retryPolicy };
    this.fetchFn = options.fetchFn ?? (fetch as unknown as HostedFetchFn);
    this.logger = options.logger;
  }

  public get isConnected(): boolean {
    return this.connected;
  }

  public get currentSessionId(): string | null {
    return this.sessionId;
  }

  public async connect(signal?: AbortSignal): Promise<{ protocolVersion: string; sessionId: string | null }> {
    const response = await this.sendJsonRpc(
      'initialize',
      {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'codeforge-hosted-client', version: '0.1.0' },
      },
      signal,
    );

    this.connected = true;
    const result = (response.result ?? {}) as { protocolVersion?: string };
    return {
      protocolVersion: result.protocolVersion ?? '2025-03-26',
      sessionId: this.sessionId,
    };
  }

  public async ping(signal?: AbortSignal): Promise<{ ok: boolean }> {
    await this.sendJsonRpc('ping', {}, signal);
    return { ok: true };
  }

  public async disconnect(): Promise<void> {
    if (!this.connected && !this.sessionId) {
      return;
    }
    const sid = this.sessionId;
    this.connected = false;
    this.sessionId = null;

    if (!sid) {
      return;
    }

    try {
      const { headerValue } = await this.credentialResolver.buildAuthHeader();
      await this.fetchFn(this.endpointUrl.toString(), {
        method: 'DELETE',
        headers: {
          Authorization: headerValue,
          'Mcp-Session-Id': sid,
          'X-CodeForge-Tenant-Id': this.tenantContext.tenantId,
          'X-CodeForge-Project-Id': this.tenantContext.projectId,
          'X-CodeForge-Runtime-Id': this.tenantContext.runtimeId,
        },
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 2_000)),
        redirect: 'error',
      });
    } catch {
      // Graceful best-effort disconnect
    }
  }

  public async sendJsonRpc(
    method: string,
    params: Record<string, unknown>,
    externalSignal?: AbortSignal,
  ): Promise<{ id: number; result?: unknown }> {
    if (externalSignal?.aborted) {
      throw new RuntimeError('Hosted request cancelled via AbortSignal.', 'HOSTED_CANCELLED');
    }

    const targetUrl = this.endpointUrl.toString();
    if (new URL(targetUrl).origin !== this.pinnedOrigin) {
      throw new RuntimeError(
        'Refusing to send credentials to unexpected host origin.',
        'HOSTED_ORIGIN_MISMATCH',
      );
    }

    const id = ++this.requestCounter;
    const payload = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params,
    });

    let lastError: Error | null = null;
    const maxAttempts = 1 + Math.max(0, this.retryPolicy.maxRetries);

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (externalSignal?.aborted) {
        throw new RuntimeError('Hosted request cancelled via AbortSignal.', 'HOSTED_CANCELLED');
      }

      const { headerValue, secret } = await this.credentialResolver.buildAuthHeader();
      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const combinedSignal = externalSignal
        ? AbortSignal.any([timeoutSignal, externalSignal])
        : timeoutSignal;

      const headers: Record<string, string> = {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        Authorization: headerValue,
        'X-CodeForge-Tenant-Id': this.tenantContext.tenantId,
        'X-CodeForge-Project-Id': this.tenantContext.projectId,
        'X-CodeForge-Runtime-Id': this.tenantContext.runtimeId,
      };
      if (this.tenantContext.userId) {
        headers['X-CodeForge-User-Id'] = this.tenantContext.userId;
      }
      if (this.sessionId) {
        headers['Mcp-Session-Id'] = this.sessionId;
      }

      // Never log headers containing Authorization
      this.logger?.debug(`Hosted MCP ${method} attempt ${attempt}/${maxAttempts} -> ${this.pinnedOrigin}`);

      try {
        const res = await this.fetchFn(targetUrl, {
          method: 'POST',
          headers,
          body: payload,
          signal: combinedSignal,
          redirect: 'error',
        });

        const rawText = await res.text();
        if (Buffer.byteLength(rawText, 'utf8') > this.maxResponseBytes) {
          throw new RuntimeError(
            `Hosted response exceeded maximum size of ${this.maxResponseBytes} bytes.`,
            'HOSTED_RESPONSE_TOO_LARGE',
          );
        }

        if (isNonRetryableAuthStatus(res.status)) {
          const safeMsg = redactRuntimeText(rawText.slice(0, 300), [secret]);
          throw new RuntimeAuthError(
            `Hosted ${res.status === 401 ? 'authentication' : 'authorization'} failed (HTTP ${res.status}): ${safeMsg}`,
          );
        }

        if (!res.ok) {
          const safeMsg = redactRuntimeText(rawText.slice(0, 300), [secret]);
          const err = new RuntimeError(
            `Hosted server returned HTTP ${res.status}: ${safeMsg}`,
            res.status >= 500 ? 'HOSTED_SERVER_UNAVAILABLE' : 'HOSTED_REQUEST_FAILED',
          );
          if (isTransientStatus(res.status) && attempt < maxAttempts) {
            lastError = err;
            await this.sleepBackoff(attempt, externalSignal);
            continue;
          }
          throw err;
        }

        const returnedSession = res.headers.get('mcp-session-id');
        if (returnedSession) {
          this.sessionId = returnedSession;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          throw new RuntimeError('Hosted server returned invalid JSON-RPC payload.', 'HOSTED_INVALID_RESPONSE');
        }

        const rpc = parsed as { id?: number; result?: unknown; error?: { message?: string } };
        if (rpc.error) {
          throw new RuntimeError(
            `Hosted MCP error: ${redactRuntimeText(rpc.error.message ?? 'unknown error', [secret])}`,
            'HOSTED_RPC_ERROR',
          );
        }

        return { id: rpc.id ?? id, result: rpc.result };
      } catch (err) {
        if (err instanceof RuntimeAuthError) {
          throw err;
        }
        if (externalSignal?.aborted) {
          throw new RuntimeError('Hosted request cancelled via AbortSignal.', 'HOSTED_CANCELLED', err);
        }
        if (
          err instanceof RuntimeError &&
          (err.code === 'HOSTED_RESPONSE_TOO_LARGE' ||
            err.code === 'HOSTED_INVALID_RESPONSE' ||
            err.code === 'HOSTED_RPC_ERROR' ||
            err.code === 'HOSTED_REQUEST_FAILED')
        ) {
          throw err;
        }

        const safeErrMsg = redactRuntimeText(
          err instanceof Error ? err.message : String(err),
          [secret],
        );
        const wrapped = new RuntimeError(
          `Hosted connection failed: ${safeErrMsg}`,
          'HOSTED_CONNECTION_ERROR',
          err,
        );
        if (attempt < maxAttempts) {
          lastError = wrapped;
          await this.sleepBackoff(attempt, externalSignal);
          continue;
        }
        throw wrapped;
      }
    }

    throw lastError ?? new RuntimeError('Hosted request failed after retries.', 'HOSTED_CONNECTION_ERROR');
  }

  private async sleepBackoff(attempt: number, signal?: AbortSignal): Promise<void> {
    const exp = Math.min(
      this.retryPolicy.maxDelayMs,
      this.retryPolicy.baseDelayMs * 2 ** (attempt - 1),
    );
    const jitter = exp * this.retryPolicy.jitterRatio * Math.random();
    const delayMs = Math.round(exp + jitter);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        reject(new RuntimeError('Hosted retry backoff cancelled via AbortSignal.', 'HOSTED_CANCELLED'));
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }
}

export function createRuntimeId(): string {
  return `rt_${randomUUID()}`;
}
