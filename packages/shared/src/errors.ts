export class CodeForgeError extends Error {
  public readonly code: string;
  public override readonly cause?: unknown;

  constructor(message: string, code: string, cause?: unknown) {
    super(message);
    this.name = 'CodeForgeError';
    this.code = code;
    this.cause = cause;
  }
}

export class ConfigError extends CodeForgeError {
  constructor(message: string, cause?: unknown) {
    super(message, 'CONFIG_ERROR', cause);
    this.name = 'ConfigError';
  }
}

export class SecurityError extends CodeForgeError {
  constructor(message: string, cause?: unknown) {
    super(message, 'SECURITY_ERROR', cause);
    this.name = 'SecurityError';
  }
}

export class ScannerError extends CodeForgeError {
  constructor(message: string, cause?: unknown) {
    super(message, 'SCANNER_ERROR', cause);
    this.name = 'ScannerError';
  }
}

export class ParseError extends CodeForgeError {
  public readonly filePath: string;

  constructor(message: string, filePath: string, cause?: unknown) {
    super(message, 'PARSE_ERROR', cause);
    this.name = 'ParseError';
    this.filePath = filePath;
  }
}
