import { CodeForgeError } from '@codeforge/shared';

export class RuntimeError extends CodeForgeError {
  constructor(message: string, code = 'RUNTIME_ERROR', cause?: unknown) {
    super(message, code, cause);
    this.name = 'RuntimeError';
  }
}

export class UnsupportedRuntimeModeError extends RuntimeError {
  public readonly requestedMode: string;

  constructor(requestedMode: string) {
    super(
      `Unsupported runtime mode "${requestedMode}". Supported modes: local, hosted. Silent fallback is disabled.`,
      'UNSUPPORTED_RUNTIME_MODE',
    );
    this.name = 'UnsupportedRuntimeModeError';
    this.requestedMode = requestedMode;
  }
}

export class RuntimeConfigError extends RuntimeError {
  constructor(message: string, cause?: unknown) {
    super(message, 'RUNTIME_CONFIG_ERROR', cause);
    this.name = 'RuntimeConfigError';
  }
}

export class RuntimeLifecycleError extends RuntimeError {
  public readonly currentState: string;
  public readonly attemptedAction: string;

  constructor(currentState: string, attemptedAction: string, message?: string) {
    super(
      message ??
        `Invalid runtime lifecycle transition: cannot "${attemptedAction}" while in state "${currentState}".`,
      'RUNTIME_LIFECYCLE_ERROR',
    );
    this.name = 'RuntimeLifecycleError';
    this.currentState = currentState;
    this.attemptedAction = attemptedAction;
  }
}

export class RuntimeAuthError extends RuntimeError {
  constructor(message: string, cause?: unknown) {
    super(message, 'RUNTIME_AUTH_ERROR', cause);
    this.name = 'RuntimeAuthError';
  }
}
