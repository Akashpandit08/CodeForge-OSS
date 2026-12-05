import { randomUUID } from 'node:crypto';
import { CodeForgeError } from '@codeforge/shared';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{8,}\b/g,
  /\bcf_live_[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\bya29\.[A-Za-z0-9._-]+\b/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

export function redactMcpSecrets(text: string, extraSecrets: readonly string[] = []): string {
  let sanitized = text;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      sanitized = sanitized.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }
  return sanitized;
}

export function collectHeaderSecrets(
  ...headerMaps: Array<Record<string, string> | undefined>
): string[] {
  const secrets: string[] = [];
  for (const map of headerMaps) {
    if (!map) continue;
    for (const [k, v] of Object.entries(map)) {
      const lower = k.toLowerCase();
      if (
        lower === 'authorization' ||
        lower.includes('token') ||
        lower.includes('key') ||
        lower.includes('secret')
      ) {
        if (v) {
          secrets.push(v);
          const spaceIdx = v.indexOf(' ');
          if (spaceIdx !== -1) {
            const tokenPart = v.slice(spaceIdx + 1).trim();
            if (tokenPart) secrets.push(tokenPart);
          }
        }
      }
    }
  }
  return secrets;
}

export class McpClientError extends CodeForgeError {
  public readonly correlationId: string;

  constructor(message: string, code: string, correlationId = randomUUID(), cause?: unknown) {
    super(message, code, cause);
    this.name = 'McpClientError';
    this.correlationId = correlationId;
  }
}

export class ConnectionError extends McpClientError {
  constructor(message: string, correlationId = randomUUID(), cause?: unknown) {
    super(message, 'MCP_CONNECTION_ERROR', correlationId, cause);
    this.name = 'ConnectionError';
  }
}

export class ToolNotFoundError extends McpClientError {
  public readonly toolName: string;

  constructor(toolName: string, message?: string, correlationId = randomUUID()) {
    super(
      message ?? `MCP tool "${toolName}" was not found on the connected server.`,
      'MCP_TOOL_NOT_FOUND',
      correlationId,
    );
    this.name = 'ToolNotFoundError';
    this.toolName = toolName;
  }
}

export class ValidationError extends McpClientError {
  public readonly validationErrors: string[];

  constructor(
    message: string,
    validationErrors: string[] = [],
    correlationId = randomUUID(),
    cause?: unknown,
  ) {
    super(message, 'MCP_VALIDATION_ERROR', correlationId, cause);
    this.name = 'ValidationError';
    this.validationErrors = validationErrors;
  }
}

export class ToolExecutionError extends McpClientError {
  public readonly toolName: string;
  public readonly toolContent: unknown[];

  constructor(
    toolName: string,
    message: string,
    toolContent: unknown[] = [],
    correlationId = randomUUID(),
    cause?: unknown,
  ) {
    super(message, 'MCP_TOOL_EXECUTION_ERROR', correlationId, cause);
    this.name = 'ToolExecutionError';
    this.toolName = toolName;
    this.toolContent = toolContent;
  }
}

export type TimeoutOutcome = 'unknown' | 'not_sent';

/**
 * Thrown when an MCP request times out or is aborted.
 *
 * When `outcome === 'unknown'`, the request was already sent to the server and
 * may have been partially or fully executed. Callers MUST reconcile state
 * (for example, by calling a read/get/status tool) before retrying a mutation.
 * When `outcome === 'not_sent'`, the request was cancelled/aborted before
 * dispatch and is safe to retry.
 */
export class TimeoutError extends McpClientError {
  public readonly timeoutMs: number;
  public readonly outcome: TimeoutOutcome;

  constructor(
    message: string,
    timeoutMs: number,
    correlationId = randomUUID(),
    cause?: unknown,
    outcome: TimeoutOutcome = 'unknown',
  ) {
    super(message, 'MCP_TIMEOUT_ERROR', correlationId, cause);
    this.name = 'TimeoutError';
    this.timeoutMs = timeoutMs;
    this.outcome = outcome;
  }
}
