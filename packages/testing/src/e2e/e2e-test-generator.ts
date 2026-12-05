import path from 'node:path';
import { generateMcpProject } from '@codeforge/core';
import type { ToolBlueprint } from '@codeforge/mcp-generator';
import { registerAdapterTests } from '../adapter/adapter-test-generator.js';
import {
  blueprintsToSchemaTargets,
  registerSchemaTests,
} from '../schema/schema-test-generator.js';
import type { TestRegistry } from '../test-registry.js';
import type { TestEvidenceRef } from '../types.js';
import {
  compareTreeHashes,
  validateGeneratedProjectDirectory,
} from './e2e-test-runner.js';
import type { E2EGeneratedProjectValidation } from './e2e-test-types.js';

export interface RegisterE2ESourceTestsInput {
  registry: TestRegistry;
  sourceRoot: string;
  generatedDir: string;
  blueprints: ToolBlueprint[];
  registeredToolNames: string[];
  beforeHashes: Map<string, string>;
  afterHashes: Map<string, string>;
  validation: E2EGeneratedProjectValidation;
  includeHighRisk: boolean;
}

export function registerE2ESourceTests(input: RegisterE2ESourceTestsInput): void {
  const {
    registry,
    sourceRoot,
    generatedDir,
    blueprints,
    registeredToolNames,
    beforeHashes,
    afterHashes,
    validation,
    includeHighRisk,
  } = input;

  const sourceEvidence: TestEvidenceRef[] = [
    {
      filePath: sourceRoot,
      note: 'Analyzed source project root',
    },
  ];
  const generatedEvidence: TestEvidenceRef[] = [
    {
      filePath: path.join(generatedDir, 'src/tools.ts'),
      note: 'Generated MCP tool registration module',
    },
  ];

  // 1. Generated project structure & content validation
  registry.register({
    id: 'e2e.generated_project.structure_and_secrets',
    name: 'Generated MCP project structure, imports, and secret-free validation',
    category: 'end_to_end',
    severity: 'critical',
    handler: () => {
      if (!validation.valid) {
        return {
          status: 'failed',
          severity: 'critical',
          message: 'Generated MCP project failed structural or security validation',
          errorDetails: validation.errors.join('; '),
          evidenceRefs: generatedEvidence,
        };
      }
      return {
        status: 'passed',
        severity: 'info',
        message: `Validated ${validation.checkedFiles.length} generated files with zero secret leaks`,
        evidenceRefs: generatedEvidence,
      };
    },
  });

  // 2. Registered tools match approved blueprints; rejected tools excluded
  registry.register({
    id: 'e2e.security.approval_and_risk_gates',
    name: 'Approval and risk gates exclude rejected, critical, unknown, and unapproved high-risk tools',
    category: 'security',
    severity: 'critical',
    handler: () => {
      const registeredSet = new Set(registeredToolNames);
      const violations: string[] = [];

      for (const bp of blueprints) {
        const mustExclude =
          bp.approvalStatus === 'rejected' ||
          !bp.suitable ||
          bp.riskLevel === 'critical' ||
          bp.riskLevel === 'unknown' ||
          bp.adapterType === 'unsupported' ||
          (bp.riskLevel === 'high' && !includeHighRisk);

        if (mustExclude && registeredSet.has(bp.toolName)) {
          violations.push(
            `Tool "${bp.toolName}" (risk=${bp.riskLevel}, approval=${bp.approvalStatus}, adapter=${bp.adapterType}) should not be registered`,
          );
        }
      }

      if (violations.length > 0) {
        return {
          status: 'failed',
          severity: 'critical',
          message: 'Approval or risk gate violation detected in generated MCP server',
          errorDetails: violations.join('; '),
          evidenceRefs: generatedEvidence,
        };
      }

      return {
        status: 'passed',
        severity: 'info',
        message: `Verified approval/risk gating across ${blueprints.length} blueprint(s) (${registeredToolNames.length} registered)`,
        evidenceRefs: generatedEvidence,
      };
    },
  });

  // 3. Source immutability regression
  registry.register({
    id: 'e2e.security.source_immutability',
    name: 'Source project files remain unchanged after full E2E pipeline',
    category: 'security',
    severity: 'critical',
    handler: () => {
      const diffs = compareTreeHashes(beforeHashes, afterHashes);
      if (diffs.length > 0) {
        return {
          status: 'failed',
          severity: 'critical',
          message: 'Source project files were modified during E2E pipeline execution',
          errorDetails: diffs.join('; '),
          evidenceRefs: sourceEvidence,
        };
      }
      return {
        status: 'passed',
        severity: 'info',
        message: `Verified SHA-256 immutability across ${beforeHashes.size} source file(s)`,
        evidenceRefs: sourceEvidence,
      };
    },
  });

  // 4. Path traversal / unsafe output directory protection
  registry.register({
    id: 'e2e.security.path_traversal_blocked',
    name: 'Generator blocks writing inside source directory or unsafe traversal paths',
    category: 'security',
    severity: 'critical',
    handler: async () => {
      const unsafeTargets = [
        sourceRoot,
        path.dirname(sourceRoot),
      ];

      for (const unsafeOut of unsafeTargets) {
        let blocked = false;
        try {
          await generateMcpProject({
            projectRoot: sourceRoot,
            outputDir: unsafeOut,
            force: true,
          });
        } catch {
          blocked = true;
        }
        if (!blocked) {
          return {
            status: 'failed',
            severity: 'critical',
            message: `Generator failed to block unsafe output path "${unsafeOut}"`,
            evidenceRefs: sourceEvidence,
          };
        }
      }

      return {
        status: 'passed',
        severity: 'info',
        message: 'Blocked unsafe output paths overlapping source project directory',
        evidenceRefs: sourceEvidence,
      };
    },
  });

  // 5. Register Milestone 2 Schema Tests and Milestone 3 Adapter/Runtime/Permission Tests
  if (blueprints.length > 0) {
    registerSchemaTests(registry, blueprintsToSchemaTargets(blueprints));
    registerAdapterTests(registry, blueprints);
  } else {
    registry.register({
      id: 'e2e.pipeline.no_blueprints_available',
      name: 'No MCP tool blueprints produced for empty or non-candidate project',
      category: 'end_to_end',
      severity: 'info',
      handler: () => ({
        status: 'skipped',
        severity: 'info',
        message: 'No tool blueprints generated; schema and adapter suites skipped cleanly',
        evidenceRefs: sourceEvidence,
      }),
    });
  }
}

export function registerE2EGeneratedDirTests(
  registry: TestRegistry,
  generatedDir: string,
): void {
  const evidence: TestEvidenceRef[] = [
    {
      filePath: generatedDir,
      note: 'Existing generated MCP project directory',
    },
  ];

  registry.register({
    id: 'e2e.generated_dir.validation',
    name: 'Validate existing generated MCP project directory',
    category: 'end_to_end',
    severity: 'critical',
    handler: async () => {
      const validation = await validateGeneratedProjectDirectory(generatedDir);
      if (!validation.valid) {
        return {
          status: 'failed',
          severity: 'critical',
          message: 'Existing generated MCP project failed validation',
          errorDetails: validation.errors.join('; '),
          evidenceRefs: evidence,
        };
      }
      return {
        status: 'passed',
        severity: 'info',
        message: `Validated ${validation.checkedFiles.length} file(s) and ${validation.registeredToolNames.length} registered tool(s)`,
        evidenceRefs: evidence,
      };
    },
  });
}
