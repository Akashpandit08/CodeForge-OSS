import { redactRuntimeText } from './runtime-config.js';
import { RuntimeAuthError, RuntimeError } from './runtime-errors.js';
import type { RuntimeMode } from './runtime-types.js';

export type ToolRisk = 'low' | 'medium' | 'high' | 'critical' | 'unknown';
export type ToolApproval = 'approved' | 'approved_high_risk' | 'rejected';

export interface RuntimeToolPolicyDescriptor {
  mode?: RuntimeMode;
  toolName: string;
  suitable: boolean;
  riskLevel: ToolRisk;
  approvalStatus: ToolApproval;
  allowHighRisk: boolean;
  authRequired: boolean;
  authToken?: string;
  expectedAuthToken?: string;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
  };
}

export type LocalToolPolicyDescriptor = RuntimeToolPolicyDescriptor;

/**
 * Shared runtime security policy enforced identically across Local and Hosted modes.
 * Tool approval cannot be bypassed by changing runtime mode or MCP annotations.
 */
export function assertRuntimeToolPolicy(descriptor: RuntimeToolPolicyDescriptor): void {
  if (!descriptor.suitable || descriptor.approvalStatus === 'rejected') {
    throw new RuntimeError(
      `Tool "${descriptor.toolName}" is rejected or unsuitable and cannot execute.`,
      'TOOL_POLICY_DENIED',
    );
  }
  if (descriptor.riskLevel === 'critical' || descriptor.riskLevel === 'unknown') {
    throw new RuntimeError(
      `Tool "${descriptor.toolName}" with risk "${descriptor.riskLevel}" is blocked from execution.`,
      'TOOL_RISK_BLOCKED',
    );
  }
  if (descriptor.riskLevel === 'high' || descriptor.approvalStatus === 'approved_high_risk') {
    if (descriptor.approvalStatus !== 'approved_high_risk' || !descriptor.allowHighRisk) {
      throw new RuntimeError(
        `High-risk tool "${descriptor.toolName}" requires explicit approval.`,
        'HIGH_RISK_APPROVAL_REQUIRED',
      );
    }
  }
  if (descriptor.authRequired) {
    if (
      !descriptor.authToken ||
      (descriptor.expectedAuthToken && descriptor.authToken !== descriptor.expectedAuthToken)
    ) {
      throw new RuntimeAuthError(
        `Authentication required for tool "${descriptor.toolName}".`,
      );
    }
  }
}

export function assertLocalToolPolicy(descriptor: LocalToolPolicyDescriptor): void {
  assertRuntimeToolPolicy(descriptor);
}

export class BoundedRuntimeExecutor {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly defaultTimeoutMs: number,
  ) {}

  public get activeCount(): number {
    return this.active;
  }

  async run<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    options: { timeoutMs?: number; signal?: AbortSignal; secrets?: string[] } = {},
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new RuntimeError('Execution cancelled via AbortSignal.', 'EXECUTION_CANCELLED');
    }

    await this.acquireSlot();
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    try {
      return await Promise.race([
        fn(combinedSignal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new RuntimeError(`Execution timed out after ${timeoutMs}ms`, 'EXECUTION_TIMEOUT'));
          }, timeoutMs);
          if (options.signal) {
            onAbort = () =>
              reject(new RuntimeError('Execution cancelled via AbortSignal.', 'EXECUTION_CANCELLED'));
            options.signal.addEventListener('abort', onAbort, { once: true });
          }
        }),
      ]);
    } catch (err) {
      const msg = redactRuntimeText(
        err instanceof Error ? err.message : String(err),
        options.secrets ?? [],
      );
      if (err instanceof RuntimeError) {
        throw new RuntimeError(msg, err.code);
      }
      throw new RuntimeError(msg, 'EXECUTION_FAILED');
    } finally {
      if (timer) clearTimeout(timer);
      if (options.signal && onAbort) {
        options.signal.removeEventListener('abort', onAbort);
      }
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private releaseSlot(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.queue.shift();
    if (next) next();
  }
}

export interface ExecuteWithRuntimePolicyOptions<TArgs, TResult> {
  policy: RuntimeToolPolicyDescriptor;
  executor: BoundedRuntimeExecutor;
  args: TArgs;
  validateInput: (args: TArgs) => { valid: true } | { valid: false; errors: string[] };
  timeoutMs?: number;
  signal?: AbortSignal;
  handler: (args: TArgs, signal: AbortSignal) => Promise<TResult>;
}

/**
 * Executes a tool handler under shared runtime policy, input schema validation,
 * bounded concurrency, timeout, AbortSignal cancellation, and secret redaction.
 */
export async function executeWithRuntimePolicy<TArgs, TResult>(
  options: ExecuteWithRuntimePolicyOptions<TArgs, TResult>,
): Promise<TResult> {
  assertRuntimeToolPolicy(options.policy);

  const validation = options.validateInput(options.args);
  if (!validation.valid) {
    throw new RuntimeError(
      `Invalid input arguments for "${options.policy.toolName}": ${validation.errors.join('; ')}`,
      'INPUT_VALIDATION_FAILED',
    );
  }

  const secrets = [
    options.policy.authToken ?? '',
    options.policy.expectedAuthToken ?? '',
  ].filter(Boolean);

  return options.executor.run((sig) => options.handler(options.args, sig), {
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    secrets,
  });
}
