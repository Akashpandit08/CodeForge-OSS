import { describe, expect, it } from 'vitest';
import {
  SchemaTestRunner,
  TestOrchestrator,
  TestRegistry,
  blueprintsToSchemaTargets,
  generateInputSchemaCases,
  registerSchemaTests,
  type SchemaTargetInput,
} from '@codeforge/testing';
import { scanProject } from '@codeforge/core';
import { buildToolBlueprints } from '@codeforge/mcp-generator';
import { createTempProject } from '@codeforge/testing';

describe('Phase 5 – Milestone 2: Schema Testing Engine', () => {
  it('generates and passes comprehensive Draft 2020-12 input and output schema tests', async () => {
    const target: SchemaTargetInput = {
      toolId: 'bp_rich_tool',
      toolName: 'create_customer_order',
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        additionalProperties: false,
        required: ['email', 'quantity', 'tier', 'tags', 'meta'],
        properties: {
          email: { type: 'string', format: 'email', minLength: 5, maxLength: 50 },
          quantity: { type: 'integer', minimum: 1, maximum: 100 },
          tier: { type: 'string', enum: ['standard', 'priority'] },
          tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
          note: { type: ['string', 'null'] },
          meta: {
            type: 'object',
            additionalProperties: false,
            required: ['source'],
            properties: { source: { type: 'string' } },
          },
        },
      },
      outputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        additionalProperties: false,
        required: ['orderId', 'status'],
        properties: {
          orderId: { type: 'string', format: 'uuid' },
          status: { type: 'string', enum: ['created', 'queued'] },
        },
      },
    };

    // Deterministic case generation
    const cases1 = generateInputSchemaCases(target);
    const cases2 = generateInputSchemaCases(target);
    expect(cases1).toEqual(cases2);
    expect(cases1.some((c) => c.id.includes('missing_email'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('additional_props'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('bad_enum_tier'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('min_len_email'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('max_len_email'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('min_num_quantity'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('max_num_quantity'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('min_items_tags'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('max_items_tags'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('bad_format_email'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('null_accepted_note'))).toBe(true);
    expect(cases1.some((c) => c.id.includes('nested_extra_meta'))).toBe(true);

    const registry = new TestRegistry();
    const registeredCount = registerSchemaTests(registry, [target]);
    expect(registeredCount).toBeGreaterThan(20);

    const orchestrator = new TestOrchestrator();
    const report = await orchestrator.execute({ registry });

    expect(report.summary.failed).toBe(0);
    expect(report.summary.errors).toBe(0);
    expect(report.summary.overallStatus).toBe('passed');
    expect(report.results.every((r) => r.toolId === 'bp_rich_tool')).toBe(true);
  });

  it('skips valid synthesis for untyped required fields and missing outputSchema without guessing', () => {
    const target: SchemaTargetInput = {
      toolId: 'bp_untyped',
      toolName: 'untyped_tool',
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        required: ['payload'],
        properties: {
          payload: { description: 'Unannotated parameter' },
        },
        additionalProperties: false,
      },
      // No outputSchema
    };

    const registry = new TestRegistry();
    registerSchemaTests(registry, [target]);

    return new TestOrchestrator().execute({ registry }).then((report) => {
      const validInputRes = report.results.find((r) => r.id === 'bp_untyped__input__valid');
      const outputRes = report.results.find((r) => r.id === 'bp_untyped__output__unavailable');
      expect(validInputRes?.status).toBe('skipped');
      expect(outputRes?.status).toBe('skipped');
      expect(outputRes?.message).toContain('unavailable');
    });
  });

  it('reports invalid JSON Schemas and oversized schemas/fixtures safely', () => {
    const runner = new SchemaTestRunner({ maxSchemaBytes: 200, maxPayloadBytes: 100 });

    // Invalid JSON Schema (invalid type keyword value)
    const badSchema = runner.compileSchema({ type: 'not-a-valid-json-schema-type' });
    expect(badSchema.ok).toBe(false);

    // Oversized schema
    const hugeSchema = runner.compileSchema({
      type: 'object',
      description: 'x'.repeat(300),
    });
    expect(hugeSchema.ok).toBe(false);
    expect(hugeSchema.error).toContain('exceeds maximum limit');

    // Oversized fixture payload
    const okSchema = runner.compileSchema({ type: 'object' });
    expect(okSchema.ok).toBe(true);
    const hugePayload = runner.validatePayload(okSchema.validator!, { data: 'y'.repeat(200) });
    expect(hugePayload.valid).toBe(false);
    expect(hugePayload.errors[0]).toContain('exceeds maximum limit');
  });

  it('integrates with ToolBlueprints from real scanned TypeScript project', async () => {
    const tmp = await createTempProject('codeforge-p5m2-bp-');
    try {
      await tmp.writeFile(
        'src/math.ts',
        `/**
 * Add two numbers.
 */
export function add(a: number, b: number): number {
  return a + b;
}
`,
      );
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const bpResult = buildToolBlueprints(scan.manifest);
      const targets = blueprintsToSchemaTargets(bpResult.blueprints);

      const registry = new TestRegistry();
      registerSchemaTests(registry, targets);

      const report = await new TestOrchestrator().execute({
        registry,
        config: { enabledCategories: ['schema', 'input_validation', 'output_validation'] },
      });

      expect(report.summary.overallStatus).toBe('passed');
      expect(report.summary.failed).toBe(0);
    } finally {
      await tmp.cleanup();
    }
  });
});
