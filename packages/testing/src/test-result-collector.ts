import { redactSensitiveTestText } from './test-context.js';
import { TestResultSchema, type TestResult } from './types.js';

export class TestResultCollector {
  private readonly results: TestResult[] = [];

  add(result: TestResult): TestResult {
    const sanitized: TestResult = TestResultSchema.parse({
      ...result,
      message: redactSensitiveTestText(result.message),
      errorDetails: result.errorDetails
        ? redactSensitiveTestText(result.errorDetails)
        : undefined,
    });
    this.results.push(sanitized);
    return sanitized;
  }

  getAll(): TestResult[] {
    return [...this.results].sort((a, b) => a.id.localeCompare(b.id));
  }

  clear(): void {
    this.results.length = 0;
  }
}
