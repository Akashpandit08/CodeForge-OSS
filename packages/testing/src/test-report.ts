import { meetsSeverityThreshold, type ResolvedTestEngineConfig } from './test-config.js';
import { TestReportSchema, type TestReport, type TestResult, type TestSummary } from './types.js';

export function buildTestReport(
  results: TestResult[],
  config: ResolvedTestEngineConfig,
  totalDurationMs?: number,
): TestReport {
  const sortedResults = [...results].sort((a, b) => a.id.localeCompare(b.id));

  const total = sortedResults.length;
  const passed = sortedResults.filter((r) => r.status === 'passed').length;
  const failed = sortedResults.filter((r) => r.status === 'failed').length;
  const skipped = sortedResults.filter((r) => r.status === 'skipped').length;
  const errors = sortedResults.filter((r) => r.status === 'error').length;

  const executed = total - skipped;
  const passPercentage =
    total === 0
      ? 100
      : executed === 0
        ? 0
        : Number(((passed / executed) * 100).toFixed(2));

  const hasThresholdFailure = sortedResults.some(
    (r) => r.status === 'failed' && meetsSeverityThreshold(r.severity, config.severityThreshold),
  );
  const hasWarningFailure =
    config.failOnWarning &&
    sortedResults.some((r) => r.status === 'failed' || r.severity === 'medium' || r.severity === 'high' || r.severity === 'critical');

  const overallStatus: TestSummary['overallStatus'] =
    errors > 0
      ? 'error'
      : hasThresholdFailure || hasWarningFailure
        ? 'failed'
        : 'passed';

  const computedDuration =
    totalDurationMs ?? sortedResults.reduce((sum, r) => sum + r.durationMs, 0);

  return TestReportSchema.parse({
    summary: {
      total,
      passed,
      failed,
      skipped,
      errors,
      passPercentage,
      overallStatus,
      totalDurationMs: Math.max(0, computedDuration),
    },
    results: sortedResults,
    generatedAt: new Date().toISOString(),
  });
}
