import type { Logger } from '@codeforge/shared';
import type { ResolvedTestEngineConfig } from './test-config.js';
import { createTestExecutionContext } from './test-context.js';
import { TestResultCollector } from './test-result-collector.js';
import type { TestCaseDefinition, TestResult } from './types.js';

export interface TestRunnerOptions {
  config: ResolvedTestEngineConfig;
  logger?: Logger;
}

export class TestRunner {
  private readonly config: ResolvedTestEngineConfig;
  private readonly logger?: Logger;

  constructor(options: TestRunnerOptions) {
    this.config = options.config;
    this.logger = options.logger;
  }

  async run(testCases: TestCaseDefinition[]): Promise<TestResult[]> {
    const collector = new TestResultCollector();
    const sortedCases = [...testCases].sort((a, b) => a.id.localeCompare(b.id));

    let cursor = 0;
    const workerCount = Math.min(this.config.maxConcurrency, Math.max(1, sortedCases.length));

    const executeOne = async (tc: TestCaseDefinition): Promise<void> => {
      if (this.config.signal?.aborted) {
        collector.add({
          id: tc.id,
          name: tc.name,
          category: tc.category,
          status: 'skipped',
          severity: tc.severity ?? 'low',
          durationMs: 0,
          message: 'Skipped due to AbortSignal cancellation',
          toolId: tc.toolId,
          adapterType: tc.adapterType,
          timestamp: new Date().toISOString(),
        });
        return;
      }

      const timeoutMs =
        this.config.perTestTimeouts[tc.id] ?? tc.timeoutMs ?? this.config.defaultTimeoutMs;
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const combinedSignal = this.config.signal
        ? AbortSignal.any([timeoutSignal, this.config.signal])
        : timeoutSignal;

      const ctx = createTestExecutionContext({
        testId: tc.id,
        category: tc.category,
        signal: combinedSignal,
        logger: this.logger,
      });

      const startMs = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        const outcome = await Promise.race([
          Promise.resolve(tc.handler(ctx)),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new Error(`Test "${tc.id}" timed out after ${timeoutMs}ms`));
            }, timeoutMs);
            if (this.config.signal) {
              this.config.signal.addEventListener(
                'abort',
                () => reject(new Error(`Test "${tc.id}" cancelled via AbortSignal`)),
                { once: true },
              );
            }
          }),
        ]);

        if (timer) clearTimeout(timer);
        const durationMs = Math.max(0, Date.now() - startMs);

        collector.add({
          id: tc.id,
          name: tc.name,
          category: tc.category,
          status: outcome.status,
          severity: outcome.severity ?? tc.severity ?? 'low',
          durationMs,
          message: outcome.message,
          errorDetails: outcome.errorDetails,
          toolId: tc.toolId,
          adapterType: tc.adapterType,
          evidenceRefs: outcome.evidenceRefs,
          timestamp: new Date().toISOString(),
        });
      } catch (err) {
        if (timer) clearTimeout(timer);
        const durationMs = Math.max(0, Date.now() - startMs);
        const message = err instanceof Error ? err.message : String(err);
        const isCancelled = Boolean(this.config.signal?.aborted);

        collector.add({
          id: tc.id,
          name: tc.name,
          category: tc.category,
          status: isCancelled ? 'skipped' : 'error',
          severity: tc.severity ?? 'medium',
          durationMs,
          message: isCancelled
            ? `Cancelled: ${message}`
            : `Unexpected test error: ${message}`,
          errorDetails: isCancelled ? undefined : message,
          toolId: tc.toolId,
          adapterType: tc.adapterType,
          timestamp: new Date().toISOString(),
        });
      }
    };

    const runWorker = async (): Promise<void> => {
      while (cursor < sortedCases.length) {
        const idx = cursor;
        cursor += 1;
        await executeOne(sortedCases[idx]!);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    return collector.getAll();
  }
}
