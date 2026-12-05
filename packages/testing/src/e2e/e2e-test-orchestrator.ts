import path from 'node:path';
import { analyzeProject, generateMcpProject } from '@codeforge/core';
import { buildToolBlueprints } from '@codeforge/mcp-generator';
import { CodeForgeError } from '@codeforge/shared';
import { createTempProject } from '../fixtures.js';
import { resolveTestEngineConfig } from '../test-config.js';
import { TestOrchestrator } from '../test-orchestrator.js';
import { TestRegistry } from '../test-registry.js';
import {
  registerE2EGeneratedDirTests,
  registerE2ESourceTests,
} from './e2e-test-generator.js';
import { buildConsolidatedE2EReport } from './e2e-test-report.js';
import {
  snapshotSourceTreeHashes,
  validateGeneratedProjectDirectory,
} from './e2e-test-runner.js';
import type {
  E2EConsolidatedReport,
  E2ERunOptions,
  E2EToolSummary,
} from './e2e-test-types.js';

export class E2ETestOrchestrator {
  async run(options: E2ERunOptions): Promise<E2EConsolidatedReport> {
    const resolvedConfig = resolveTestEngineConfig({
      maxConcurrency: options.concurrency,
      defaultTimeoutMs: options.timeoutMs,
      severityThreshold: options.severityThreshold,
      failOnWarning: options.failOnWarning,
      signal: options.signal,
    });

    if (options.generatedProjectPath) {
      const targetDir = path.resolve(options.generatedProjectPath);
      const registry = new TestRegistry();
      registerE2EGeneratedDirTests(registry, targetDir);

      const validation = await validateGeneratedProjectDirectory(targetDir);
      const orchestrator = new TestOrchestrator();
      const baseReport = await orchestrator.execute({
        registry,
        config: resolvedConfig,
      });

      return buildConsolidatedE2EReport({
        mode: 'generated_project',
        targetPath: targetDir,
        baseReport,
        tools: [],
        generatedProjectValidation: validation,
        severityThreshold: resolvedConfig.severityThreshold,
        failOnWarning: resolvedConfig.failOnWarning,
        warnings: validation.warnings,
      });
    }

    if (!options.projectPath) {
      throw new CodeForgeError(
        'Either projectPath or generatedProjectPath must be provided to E2ETestOrchestrator.',
        'INVALID_TEST_TARGET',
      );
    }

    const sourceRoot = path.resolve(options.projectPath);
    const includeHighRisk = Boolean(options.includeHighRisk);
    const useMockAi = options.useMockAi ?? true;
    const tempOut = await createTempProject('codeforge-e2e-');

    try {
      const beforeHashes = await snapshotSourceTreeHashes(sourceRoot);

      const analyzeResult = await analyzeProject({
        projectRoot: sourceRoot,
        ai: useMockAi,
        provider: 'mock',
        allowNetworkUpload: false,
        saveManifest: false,
        signal: options.signal,
      });

      const blueprintResult = buildToolBlueprints(analyzeResult.manifest, {
        allowHighRisk: includeHighRisk,
        includeRejected: true,
      });

      const generatedDir = path.join(tempOut.rootDir, 'generated-mcp');
      const genResult = await generateMcpProject({
        projectRoot: sourceRoot,
        outputDir: generatedDir,
        transport: 'stdio',
        includeHighRisk,
        ai: useMockAi,
        provider: 'mock',
        allowNetworkUpload: false,
        force: true,
        directTargetPaths: options.directTargetPaths,
        pythonTargetModules: options.pythonTargetModules,
        signal: options.signal,
      });

      const validation = await validateGeneratedProjectDirectory(
        generatedDir,
        blueprintResult.blueprints,
      );
      const afterHashes = await snapshotSourceTreeHashes(sourceRoot);

      const registry = new TestRegistry();
      registerE2ESourceTests({
        registry,
        sourceRoot,
        generatedDir,
        blueprints: blueprintResult.blueprints,
        registeredToolNames: genResult.registeredToolNames,
        beforeHashes,
        afterHashes,
        validation,
        includeHighRisk,
      });

      const orchestrator = new TestOrchestrator();
      const baseReport = await orchestrator.execute({
        registry,
        config: resolvedConfig,
      });

      const registeredSet = new Set(genResult.registeredToolNames);
      const tools: E2EToolSummary[] = blueprintResult.blueprints.map((bp) => ({
        toolId: bp.toolId,
        toolName: bp.toolName,
        adapterType: bp.adapterType,
        riskLevel: bp.riskLevel,
        approvalStatus: bp.approvalStatus,
        suitable: bp.suitable,
        registeredInGeneratedServer: registeredSet.has(bp.toolName),
      }));

      return buildConsolidatedE2EReport({
        mode: 'source_project',
        targetPath: sourceRoot,
        baseReport,
        tools,
        generatedProjectValidation: validation,
        severityThreshold: resolvedConfig.severityThreshold,
        failOnWarning: resolvedConfig.failOnWarning,
        warnings: [...analyzeResult.warnings, ...genResult.warnings, ...validation.warnings],
      });
    } finally {
      await tempOut.cleanup();
    }
  }
}
