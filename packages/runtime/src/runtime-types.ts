import { z } from 'zod';

export const RuntimeModeSchema = z.enum(['local', 'hosted']);
export type RuntimeMode = z.infer<typeof RuntimeModeSchema>;

export const RuntimeTransportSchema = z.enum(['stdio', 'streamable_http']);
export type RuntimeTransport = z.infer<typeof RuntimeTransportSchema>;

export const RuntimeAuthTypeSchema = z.enum(['none', 'bearer_env', 'api_key_env']);
export type RuntimeAuthType = z.infer<typeof RuntimeAuthTypeSchema>;

export const RuntimeLifecycleStateSchema = z.enum([
  'created',
  'initialized',
  'validated',
  'running',
  'stopped',
  'disposed',
  'error',
]);
export type RuntimeLifecycleState = z.infer<typeof RuntimeLifecycleStateSchema>;

export const RuntimeHealthStatusSchema = z.enum(['healthy', 'degraded', 'unhealthy']);
export type RuntimeHealthStatus = z.infer<typeof RuntimeHealthStatusSchema>;

export interface RuntimeModeCapabilities {
  mode: RuntimeMode;
  requiresCloudAccount: boolean;
  uploadsSourceCodeByDefault: false;
  requiresTenantIsolation: boolean;
  supportedTransports: readonly RuntimeTransport[];
}

export interface RuntimeValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface RuntimeStartResult {
  mode: RuntimeMode;
  state: RuntimeLifecycleState;
  transport: RuntimeTransport;
  startedAt: string;
  foundationOnly: boolean;
}

export interface RuntimeHealthReport {
  mode: RuntimeMode;
  state: RuntimeLifecycleState;
  status: RuntimeHealthStatus;
  checkedAt: string;
  uptimeMs: number;
  details: Record<string, string | number | boolean>;
  warnings: string[];
}

export interface RuntimeInfoSummary {
  mode: RuntimeMode;
  projectId: string;
  transport: RuntimeTransport;
  state: RuntimeLifecycleState;
  capabilities: RuntimeModeCapabilities;
  securityBoundaries: string[];
}
