import type { Logger } from '@codeforge/shared';
import { HostedRuntimeInterface } from './hosted-runtime-interface.js';
import { LocalRuntimeInterface } from './local-runtime-interface.js';
import { parseRuntimeConfig, type RuntimeConfigInput } from './runtime-config.js';
import { UnsupportedRuntimeModeError } from './runtime-errors.js';
import type { CodeForgeRuntime } from './runtime-interface.js';

/**
 * Creates a validated CodeForge runtime for the explicitly requested mode.
 * Never silently falls back from hosted to local mode.
 */
export function createRuntime(
  rawConfig: RuntimeConfigInput | unknown,
  logger?: Logger,
): CodeForgeRuntime {
  if (
    typeof rawConfig === 'object' &&
    rawConfig !== null &&
    'mode' in rawConfig &&
    typeof (rawConfig as { mode?: unknown }).mode === 'string'
  ) {
    const requested = (rawConfig as { mode: string }).mode;
    if (requested !== 'local' && requested !== 'hosted') {
      throw new UnsupportedRuntimeModeError(requested);
    }
  }

  const config = parseRuntimeConfig(rawConfig);

  if (config.mode === 'local') {
    return new LocalRuntimeInterface(config, logger);
  }
  if (config.mode === 'hosted') {
    return new HostedRuntimeInterface(config, logger);
  }

  throw new UnsupportedRuntimeModeError(String(config.mode));
}
