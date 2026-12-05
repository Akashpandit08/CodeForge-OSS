import { meetsSeverityThreshold } from '../test-config.js';
import { redactSensitiveTestText } from '../test-context.js';
import type { TestReport, TestSeverity } from '../types.js';
import type {
  E2EConsolidatedReport,
  E2EGeneratedProjectValidation,
  E2EGroupCounts,
  E2ETargetMode,
  E2EToolSummary,
} from './e2e-test-types.js';

function emptyCounts(): E2EGroupCounts {
  return { total: 0, passed: 0, failed: 0, skipped: 0, errors: 0 };
}

function incrementCounts(counts: E2EGroupCounts, status: string): void {
  counts.total += 1;
  if (status === 'passed') counts.passed += 1;
  else if (status === 'failed') counts.failed += 1;
  else if (status === 'skipped') counts.skipped += 1;
  else if (status === 'error') counts.errors += 1;
}

export function buildConsolidatedE2EReport(options: {
  mode: E2ETargetMode;
  targetPath: string;
  baseReport: TestReport;
  tools: E2EToolSummary[];
  generatedProjectValidation: E2EGeneratedProjectValidation;
  severityThreshold: TestSeverity;
  failOnWarning: boolean;
  warnings?: string[];
}): E2EConsolidatedReport {
  const byCategory: Record<string, E2EGroupCounts> = {};
  const byAdapterType: Record<string, E2EGroupCounts> = {};
  let thresholdExceeded = false;

  for (const result of options.baseReport.results) {
    const catCounts = (byCategory[result.category] ??= emptyCounts());
    incrementCounts(catCounts, result.status);

    const adapterKey = result.adapterType ?? 'framework';
    const adapterCounts = (byAdapterType[adapterKey] ??= emptyCounts());
    incrementCounts(adapterCounts, result.status);

    if (
      (result.status === 'failed' || result.status === 'error') &&
      meetsSeverityThreshold(result.severity, options.severityThreshold)
    ) {
      thresholdExceeded = true;
    }
  }

  const sanitizedWarnings = (options.warnings ?? []).map((w) => redactSensitiveTestText(w));
  if (options.failOnWarning && sanitizedWarnings.length > 0) {
    thresholdExceeded = true;
  }

  return {
    mode: options.mode,
    targetPath: options.targetPath,
    summary: options.baseReport.summary,
    byCategory,
    byAdapterType,
    tools: options.tools,
    generatedProjectValidation: {
      ...options.generatedProjectValidation,
      errors: options.generatedProjectValidation.errors.map(redactSensitiveTestText),
      warnings: options.generatedProjectValidation.warnings.map(redactSensitiveTestText),
    },
    results: options.baseReport.results,
    thresholdExceeded,
    warnings: sanitizedWarnings,
    generatedAt: options.baseReport.generatedAt,
  };
}

export function formatE2EReportText(report: E2EConsolidatedReport): string {
  const { summary } = report;
  const lines: string[] = [
    '',
    `CodeForge Test Report (${report.mode})`,
    '──────────────────────────────────────────────────',
    `Target:          ${report.targetPath}`,
    `Overall Status:  ${summary.overallStatus.toUpperCase()}`,
    `Total Tests:     ${summary.total} (passed: ${summary.passed}, failed: ${summary.failed}, skipped: ${summary.skipped}, errors: ${summary.errors})`,
    `Pass Rate:       ${summary.passPercentage}%`,
    `Duration:        ${summary.totalDurationMs}ms`,
    `Tools Evaluated: ${report.tools.length} (registered: ${report.generatedProjectValidation.registeredToolNames.length})`,
    `Project Valid:   ${report.generatedProjectValidation.valid ? 'yes' : 'no'}`,
  ];

  const categories = Object.keys(report.byCategory).sort((a, b) => a.localeCompare(b));
  if (categories.length > 0) {
    lines.push('', 'By Category:');
    for (const cat of categories) {
      const c = report.byCategory[cat]!;
      lines.push(
        `  - ${cat}: ${c.passed}/${c.total} passed (${c.failed} failed, ${c.skipped} skipped, ${c.errors} errors)`,
      );
    }
  }

  const failures = report.results.filter(
    (r) => r.status === 'failed' || r.status === 'error',
  );
  if (failures.length > 0) {
    lines.push('', 'Failures & Errors:');
    for (const f of failures) {
      lines.push(`  [${f.severity}] ${f.id}: ${f.message}`);
      if (f.errorDetails) {
        lines.push(`    details: ${f.errorDetails}`);
      }
    }
  }

  return lines.join('\n');
}
