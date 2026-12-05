import { createLogger, type Logger } from '@codeforge/shared';
import type { TestCategory, TestExecutionContext } from './types.js';

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /Bearer\s+[A-Za-z0-9._-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

export function redactSensitiveTestText(raw: string): string {
  let text = raw;
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  return text;
}

export function createTestExecutionContext(options: {
  testId: string;
  category: TestCategory;
  signal: AbortSignal;
  logger?: Logger;
}): TestExecutionContext {
  return {
    testId: options.testId,
    category: options.category,
    signal: options.signal,
    redact: redactSensitiveTestText,
    logger: options.logger ?? createLogger('silent'),
  };
}
