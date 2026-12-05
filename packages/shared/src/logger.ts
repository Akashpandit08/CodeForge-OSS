export type LogLevel = 'silent' | 'error' | 'warn' | 'info' | 'debug';

export interface Logger {
  error(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  debug(message: string, meta?: Record<string, unknown>): void;
}

const LOG_PRIORITY: Record<LogLevel, number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
};

const SENSITIVE_KEY_PATTERN = /(api[_-]?key|token|secret|password|passwd|credential|private[_-]?key)/i;

function sanitizeMeta(meta?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      sanitized[key] = '[REDACTED]';
    } else if (typeof value === 'string' && value.length > 500) {
      sanitized[key] = `${value.slice(0, 500)}...[truncated]`;
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

export function createLogger(level: LogLevel = 'info'): Logger {
  const threshold = LOG_PRIORITY[level];

  const write = (msgLevel: Exclude<LogLevel, 'silent'>, message: string, meta?: Record<string, unknown>): void => {
    if (LOG_PRIORITY[msgLevel] > threshold) {
      return;
    }
    const cleanMeta = sanitizeMeta(meta);
    const entry = cleanMeta ? `${message} ${JSON.stringify(cleanMeta)}` : message;
    if (msgLevel === 'error') {
      console.error(`[ERROR] ${entry}`);
    } else if (msgLevel === 'warn') {
      console.warn(`[WARN] ${entry}`);
    } else if (msgLevel === 'info') {
      console.info(`[INFO] ${entry}`);
    } else {
      console.debug(`[DEBUG] ${entry}`);
    }
  };

  return {
    error: (message, meta) => write('error', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    info: (message, meta) => write('info', message, meta),
    debug: (message, meta) => write('debug', message, meta),
  };
}
