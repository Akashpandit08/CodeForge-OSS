import { z } from 'zod';
import { TestCategorySchema, TestSeveritySchema, type TestSeverity } from './types.js';

export const TestEngineConfigSchema = z.object({
  maxConcurrency: z.number().int().positive().max(32).default(4),
  defaultTimeoutMs: z.number().int().positive().max(300_000).default(5000),
  perTestTimeouts: z.record(z.number().int().positive().max(300_000)).default({}),
  enabledCategories: z.array(TestCategorySchema).optional(),
  severityThreshold: TestSeveritySchema.default('low'),
  failOnWarning: z.boolean().default(false),
});

export type TestEngineConfigInput = z.input<typeof TestEngineConfigSchema> & {
  signal?: AbortSignal;
};

export type ResolvedTestEngineConfig = z.infer<typeof TestEngineConfigSchema> & {
  signal?: AbortSignal;
};

export function resolveTestEngineConfig(
  input: TestEngineConfigInput = {},
): ResolvedTestEngineConfig {
  const { signal, ...rest } = input;
  const parsed = TestEngineConfigSchema.parse(rest);
  return { ...parsed, signal };
}

const SEVERITY_RANK: Record<TestSeverity, number> = {
  info: 0,
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

export function meetsSeverityThreshold(
  severity: TestSeverity,
  threshold: TestSeverity,
): boolean {
  return SEVERITY_RANK[severity] >= SEVERITY_RANK[threshold];
}
