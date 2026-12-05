import { UnsupportedRuntimeModeError } from './runtime-errors.js';
import type { RuntimeMode, RuntimeModeCapabilities } from './runtime-types.js';

export const SUPPORTED_RUNTIME_MODES: readonly RuntimeMode[] = ['local', 'hosted'] as const;

export function parseRuntimeMode(raw?: string): RuntimeMode {
  if (raw === undefined) {
    return 'local';
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'local' || normalized === 'hosted') {
    return normalized;
  }
  throw new UnsupportedRuntimeModeError(raw);
}

export function isLocalMode(mode: RuntimeMode): boolean {
  return mode === 'local';
}

export function isHostedMode(mode: RuntimeMode): boolean {
  return mode === 'hosted';
}

export function getModeCapabilities(mode: RuntimeMode): RuntimeModeCapabilities {
  if (mode === 'local') {
    return {
      mode: 'local',
      requiresCloudAccount: false,
      uploadsSourceCodeByDefault: false,
      requiresTenantIsolation: false,
      supportedTransports: ['stdio'],
    };
  }
  return {
    mode: 'hosted',
    requiresCloudAccount: true,
    uploadsSourceCodeByDefault: false,
    requiresTenantIsolation: true,
    supportedTransports: ['streamable_http', 'stdio'],
  };
}
