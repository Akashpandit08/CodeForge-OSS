import { buildValidationCasesForSchema } from './input-schema-tests.js';
import type { SchemaTargetInput, SchemaTestCaseSpec } from './schema-test-types.js';

export function generateOutputSchemaCases(target: SchemaTargetInput): SchemaTestCaseSpec[] {
  if (!target.outputSchema) {
    return [
      {
        id: `${target.toolId}__output__unavailable`,
        name: `${target.toolName} (output): output schema unavailable`,
        category: 'output_validation',
        severity: 'info',
        toolId: target.toolId,
        targetKind: 'output',
        expectation: 'unavailable',
        reason: 'Output-schema validation unavailable: tool has no outputSchema defined',
        evidenceRefs: target.evidenceRefs,
      },
    ];
  }

  return buildValidationCasesForSchema(target, target.outputSchema, 'output');
}
