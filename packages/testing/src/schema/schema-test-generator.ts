import type { ToolBlueprint } from '@codeforge/mcp-generator';
import type { TestRegistry } from '../test-registry.js';
import type { TestCaseDefinition } from '../types.js';
import { generateInputSchemaCases } from './input-schema-tests.js';
import { generateOutputSchemaCases } from './output-schema-tests.js';
import { SchemaTestRunner } from './schema-test-runner.js';
import type {
  JsonSchemaLike,
  SchemaTargetInput,
  SchemaTestCaseSpec,
  SchemaValidatorOptions,
} from './schema-test-types.js';

export function blueprintsToSchemaTargets(blueprints: ToolBlueprint[]): SchemaTargetInput[] {
  return blueprints.map((bp) => ({
    toolId: bp.toolId,
    toolName: bp.toolName,
    inputSchema: bp.inputSchema as JsonSchemaLike,
    outputSchema: bp.outputSchema as JsonSchemaLike | undefined,
    evidenceRefs: bp.evidenceRefs,
  }));
}

function createSchemaTestCaseDefinition(
  spec: SchemaTestCaseSpec,
  target: SchemaTargetInput,
  runner: SchemaTestRunner,
): TestCaseDefinition {
  const schema = spec.targetKind === 'input' ? target.inputSchema : target.outputSchema!;

  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    severity: spec.severity,
    toolId: spec.toolId,
    handler: () => {
      if (spec.expectation === 'unavailable') {
        return {
          status: 'skipped',
          severity: spec.severity,
          message: spec.reason,
          evidenceRefs: spec.evidenceRefs,
        };
      }

      const compiled = runner.compileSchema(schema);
      if (spec.expectation === 'compile') {
        if (!compiled.ok) {
          return {
            status: 'failed',
            severity: 'high',
            message: `JSON Schema compilation failed for ${target.toolName} (${spec.targetKind})`,
            errorDetails: compiled.error,
            evidenceRefs: spec.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: `JSON Schema compiled cleanly under Draft 2020-12`,
          evidenceRefs: spec.evidenceRefs,
        };
      }

      if (!compiled.ok || !compiled.validator) {
        return {
          status: 'error',
          severity: 'high',
          message: `Cannot run fixture test because schema failed to compile`,
          errorDetails: compiled.error,
          evidenceRefs: spec.evidenceRefs,
        };
      }

      const validation = runner.validatePayload(compiled.validator, spec.payload);

      if (spec.expectation === 'valid') {
        if (validation.valid) {
          return {
            status: 'passed',
            severity: spec.severity,
            message: spec.reason,
            evidenceRefs: spec.evidenceRefs,
          };
        }
        return {
          status: 'failed',
          severity: spec.severity,
          message: `Expected valid fixture to pass, but validation failed`,
          errorDetails: validation.errors.join('; '),
          evidenceRefs: spec.evidenceRefs,
        };
      }

      // spec.expectation === 'invalid'
      if (!validation.valid) {
        return {
          status: 'passed',
          severity: spec.severity,
          message: `Correctly rejected invalid fixture: ${validation.errors[0] ?? 'invalid'}`,
          evidenceRefs: spec.evidenceRefs,
        };
      }
      return {
        status: 'failed',
        severity: spec.severity,
        message: `Expected invalid fixture to be rejected, but it passed validation`,
        evidenceRefs: spec.evidenceRefs,
      };
    },
  };
}

export function registerSchemaTests(
  registry: TestRegistry,
  targets: SchemaTargetInput[],
  options: SchemaValidatorOptions = {},
): number {
  const runner = new SchemaTestRunner(options);
  let count = 0;

  const sortedTargets = [...targets].sort((a, b) => a.toolId.localeCompare(b.toolId));

  for (const target of sortedTargets) {
    const specs = [
      ...generateInputSchemaCases(target),
      ...generateOutputSchemaCases(target),
    ];
    for (const spec of specs) {
      registry.register(createSchemaTestCaseDefinition(spec, target, runner));
      count += 1;
    }
  }

  return count;
}
