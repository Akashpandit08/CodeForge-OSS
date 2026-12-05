import { createLogger, type Logger } from '@codeforge/shared';
import type { RuntimeConfig } from './runtime-config.js';
import { RuntimeLifecycleError } from './runtime-errors.js';
import { getModeCapabilities } from './runtime-mode.js';
import type {
  RuntimeHealthReport,
  RuntimeInfoSummary,
  RuntimeLifecycleState,
  RuntimeMode,
  RuntimeStartResult,
  RuntimeValidationResult,
} from './runtime-types.js';

export interface CodeForgeRuntime {
  readonly mode: RuntimeMode;
  readonly state: RuntimeLifecycleState;
  readonly config: RuntimeConfig;
  initialize(signal?: AbortSignal): Promise<void>;
  validate(): Promise<RuntimeValidationResult>;
  start(signal?: AbortSignal): Promise<RuntimeStartResult>;
  healthCheck(): Promise<RuntimeHealthReport>;
  stop(reason?: string): Promise<void>;
  dispose(): Promise<void>;
  getInfo(): RuntimeInfoSummary;
}

export abstract class BaseCodeForgeRuntime implements CodeForgeRuntime {
  public readonly mode: RuntimeMode;
  public readonly config: RuntimeConfig;
  protected readonly logger: Logger;
  protected _state: RuntimeLifecycleState = 'created';
  protected startedAtMs: number | null = null;

  constructor(config: RuntimeConfig, logger?: Logger) {
    this.mode = config.mode;
    this.config = config;
    this.logger = logger ?? createLogger('silent');
  }

  public get state(): RuntimeLifecycleState {
    return this._state;
  }

  protected assertNotAborted(signal: AbortSignal | undefined, action: string): void {
    if (signal?.aborted) {
      throw new RuntimeLifecycleError(
        this._state,
        action,
        `Runtime "${action}" cancelled via AbortSignal.`,
      );
    }
  }

  async initialize(signal?: AbortSignal): Promise<void> {
    this.assertNotAborted(signal, 'initialize');
    if (this._state !== 'created' && this._state !== 'stopped') {
      throw new RuntimeLifecycleError(this._state, 'initialize');
    }
    await this.onInitialize(signal);
    this._state = 'initialized';
  }

  async validate(): Promise<RuntimeValidationResult> {
    if (this._state !== 'initialized' && this._state !== 'validated') {
      throw new RuntimeLifecycleError(this._state, 'validate');
    }
    const result = await this.onValidate();
    if (result.valid) {
      this._state = 'validated';
    } else {
      this._state = 'error';
    }
    return result;
  }

  async start(signal?: AbortSignal): Promise<RuntimeStartResult> {
    this.assertNotAborted(signal, 'start');
    if (this._state !== 'validated') {
      throw new RuntimeLifecycleError(
        this._state,
        'start',
        `Runtime must be in "validated" state before start() (current: "${this._state}").`,
      );
    }
    await this.onStart(signal);
    this._state = 'running';
    this.startedAtMs = Date.now();
    return {
      mode: this.mode,
      state: this._state,
      transport: this.config.transport,
      startedAt: new Date(this.startedAtMs).toISOString(),
      foundationOnly: this.isFoundationOnly(),
    };
  }

  protected isFoundationOnly(): boolean {
    return true;
  }

  async healthCheck(): Promise<RuntimeHealthReport> {
    if (this._state === 'disposed') {
      throw new RuntimeLifecycleError(this._state, 'healthCheck');
    }
    const uptimeMs = this.startedAtMs ? Math.max(0, Date.now() - this.startedAtMs) : 0;
    return this.onHealthCheck(uptimeMs);
  }

  async stop(reason = 'Graceful shutdown requested'): Promise<void> {
    if (this._state === 'disposed') {
      throw new RuntimeLifecycleError(this._state, 'stop');
    }
    if (this._state === 'stopped' || this._state === 'created') {
      this._state = 'stopped';
      return;
    }
    await this.onStop(reason);
    this.startedAtMs = null;
    this._state = 'stopped';
  }

  async dispose(): Promise<void> {
    if (this._state === 'disposed') {
      return;
    }
    if (this._state === 'running') {
      await this.stop('Disposing running runtime');
    }
    await this.onDispose();
    this.startedAtMs = null;
    this._state = 'disposed';
  }

  getInfo(): RuntimeInfoSummary {
    return {
      mode: this.mode,
      projectId: this.config.projectId,
      transport: this.config.transport,
      state: this._state,
      capabilities: getModeCapabilities(this.mode),
      securityBoundaries: this.getSecurityBoundaries(),
    };
  }

  protected abstract getSecurityBoundaries(): string[];
  protected abstract onInitialize(signal?: AbortSignal): Promise<void>;
  protected abstract onValidate(): Promise<RuntimeValidationResult>;
  protected abstract onStart(signal?: AbortSignal): Promise<void>;
  protected abstract onHealthCheck(uptimeMs: number): Promise<RuntimeHealthReport>;
  protected abstract onStop(reason: string): Promise<void>;
  protected abstract onDispose(): Promise<void>;
}
