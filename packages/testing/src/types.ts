import { z } from 'zod';
import type { Logger } from '@codeforge/shared';

export const TestCategorySchema = z.enum([
  'schema',
  'input_validation',
  'output_validation',
  'adapter',
  'runtime',
  'security',
  'permissions',
  'integration',
  'end_to_end',
]);
export type TestCategory = z.infer<typeof TestCategorySchema>;

export const TestAdapterTypeSchema = z.enum([
  'http',
  'direct_typescript',
  'python_subprocess',
  'unsupported',
]);
export type TestAdapterType = z.infer<typeof TestAdapterTypeSchema>;

export const TestStatusSchema = z.enum(['passed', 'failed', 'skipped', 'error']);
export type TestStatus = z.infer<typeof TestStatusSchema>;

export const TestSeveritySchema = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type TestSeverity = z.infer<typeof TestSeveritySchema>;

export const TestEvidenceRefSchema = z
  .object({
    filePath: z.string().min(1),
    startLine: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
    note: z.string().min(1),
  })
  .strict();
export type TestEvidenceRef = z.infer<typeof TestEvidenceRefSchema>;

export const TestResultSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    category: TestCategorySchema,
    status: TestStatusSchema,
    severity: TestSeveritySchema,
    durationMs: z.number().nonnegative(),
    message: z.string().min(1),
    errorDetails: z.string().optional(),
    toolId: z.string().min(1).optional(),
    adapterType: TestAdapterTypeSchema.optional(),
    evidenceRefs: z.array(TestEvidenceRefSchema).optional(),
    timestamp: z.string().datetime(),
  })
  .strict();
export type TestResult = z.infer<typeof TestResultSchema>;

export const TestSummarySchema = z
  .object({
    total: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    passPercentage: z.number().min(0).max(100),
    overallStatus: z.enum(['passed', 'failed', 'error']),
    totalDurationMs: z.number().nonnegative(),
  })
  .strict();
export type TestSummary = z.infer<typeof TestSummarySchema>;

export const TestReportSchema = z
  .object({
    summary: TestSummarySchema,
    results: z.array(TestResultSchema),
    generatedAt: z.string().datetime(),
  })
  .strict();
export type TestReport = z.infer<typeof TestReportSchema>;

export interface TestHandlerOutcome {
  status: TestStatus;
  message: string;
  severity?: TestSeverity;
  errorDetails?: string;
  evidenceRefs?: TestEvidenceRef[];
}

export interface TestExecutionContext {
  testId: string;
  category: TestCategory;
  signal: AbortSignal;
  redact: (text: string) => string;
  logger: Logger;
}

export type TestHandler = (
  ctx: TestExecutionContext,
) => Promise<TestHandlerOutcome> | TestHandlerOutcome;

export interface TestCaseDefinition {
  id: string;
  name: string;
  category: TestCategory;
  severity?: TestSeverity;
  enabled?: boolean;
  timeoutMs?: number;
  toolId?: string;
  adapterType?: TestAdapterType;
  handler: TestHandler;
}
