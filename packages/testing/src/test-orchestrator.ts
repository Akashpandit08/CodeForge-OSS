import type { Logger } from '@codeforge/shared';
import { resolveTestEngineConfig, type TestEngineConfigInput } from './test-config.js';
import type { TestRegistry } from './test-registry.js';
import { buildTestReport } from './test-report.js';
import { TestRunner } from './test-runner.js';
import type { TestReport } from './types.js';

export interface OrchestratorRunOptions {
  registry: TestRegistry;
  config?: TestEngineConfigInput;
  logger?: Logger;
}

export class TestOrchestrator {
  async execute(options: OrchestratorRunOptions): Promise<TestReport> {
    const resolvedConfig = resolveTestEngineConfig(options.config);
    const selectedCases = options.registry.list({
      categories: resolvedConfig.enabledCategories,
      includeDisabled: false,
    });

    const startMs = Date.now();
    const runner = new TestRunner({
      config: resolvedConfig,
      logger: options.logger,
    });

    const results = await runner.run(selectedCases);
    const totalDurationMs = Math.max(0, Date.now() - startMs);

    return buildTestReport(results, resolvedConfig, totalDurationMs);
  }
}
