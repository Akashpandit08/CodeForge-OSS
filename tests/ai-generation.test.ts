import { describe, expect, it } from 'vitest';
import {
  AnalysisCache,
  MockProvider,
  analyzeSemantics,
  buildCodeContexts,
  createAIProvider,
  generateToolDescription,
  generateToolSpecsBatch,
  mapSourceTypeToJsonSchema,
  suggestSchemasForFunction,
  validateJsonSchemaNode,
  type GeneratedToolDescription,
} from '@codeforge/ai-engine';
import { scanProject } from '@codeforge/core';
import { createTempProject } from '@codeforge/testing';

function makeSemanticStub(
  filePath: string,
  paramNames: string[],
): Record<string, unknown> {
  return {
    purpose: 'Processes validated domain input and returns structured output.',
    problemSolved: 'Encapsulates domain operation cleanly.',
    parameterMeanings: paramNames.map((name) => ({
      name,
      meaning: `Input parameter ${name}`,
      certainty: 'verified',
    })),
    returnMeaning: { description: 'Structured operation result', certainty: 'verified' },
    internalOperations: ['Executes domain logic'],
    dependenciesAndCalls: [],
    authRequirements: { required: false, detail: 'None observed', certainty: 'verified' },
    databaseInteractions: { present: false, detail: 'None observed', certainty: 'verified' },
    externalApiInteractions: { present: false, detail: 'None observed', certainty: 'verified' },
    sideEffects: [],
    errorHandling: { detail: 'Standard error propagation', certainty: 'inferred' },
    businessOperations: [],
    assumptions: [],
    unknowns: [],
    evidenceRefs: [{ filePath, startLine: 1, note: 'Function signature' }],
    confidence: 90,
    warnings: [],
  };
}

describe('Phase 3 – Milestone 4: Description Generator & Schema Suggester', () => {
  it('maps TypeScript and Python types including nested objects, arrays, enums, nullable, and unknown types', () => {
    const tsNested = mapSourceTypeToJsonSchema(
      '{ id: string; tags: string[]; meta?: { count: number; mode: "fast" | "safe" } }',
      'typescript',
    );
    expect(tsNested.certainty).toBe('verified');
    expect(tsNested.node.type).toBe('object');
    expect(tsNested.node.additionalProperties).toBe(false);
    expect(tsNested.node.required).toEqual(['id', 'tags']);
    expect(tsNested.node.properties?.tags?.type).toBe('array');
    expect(tsNested.node.properties?.meta?.properties?.mode?.enum).toEqual(['fast', 'safe']);

    const tsNullable = mapSourceTypeToJsonSchema('Promise<string | null>', 'typescript');
    expect(tsNullable.node).toEqual({ type: ['string', 'null'] });

    const pyOptional = mapSourceTypeToJsonSchema('Optional[int]', 'python');
    expect(pyOptional.node).toEqual({ type: ['integer', 'null'] });

    const pyLiteral = mapSourceTypeToJsonSchema("Literal['asc', 'desc']", 'python');
    expect(pyLiteral.node).toEqual({ type: 'string', enum: ['asc', 'desc'] });

    const pyList = mapSourceTypeToJsonSchema('list[float]', 'python');
    expect(pyList.node).toEqual({ type: 'array', items: { type: 'number' } });

    const missingType = mapSourceTypeToJsonSchema(undefined, 'typescript');
    expect(missingType.node.type).toBeUndefined();
    expect(missingType.certainty).toBe('unknown');
  });

  it('rejects invalid JSON Schemas (missing required property or excessive depth)', () => {
    expect(() =>
      validateJsonSchemaNode({
        type: 'object',
        properties: { a: { type: 'string' } },
        required: ['missingProp'],
      }),
    ).toThrow(/required property "missingProp"/i);

    expect(() =>
      validateJsonSchemaNode(
        {
          type: 'object',
          properties: {
            nested: {
              type: 'object',
              properties: { deep: { type: 'string' } },
            },
          },
        },
        2,
      ),
    ).toThrow(/exceeds maximum allowed depth/i);
  });

  it('generates grounded tool descriptions and schemas for TypeScript & Python, caches results, and blocks critical/duplicate tools', async () => {
    const tmp = await createTempProject('codeforge-m4-');
    try {
      const tsCode = `/**
 * Search orders by status and limit.
 */
export function searchOrders(
  status: 'open' | 'closed',
  limit: number = 10,
  cursor: string | null = null,
): string[] {
  return [status, String(limit), String(cursor)];
}

export function untypedFn(x) {
  return x;
}

export function dangerousRun(cmd: string): void {
  eval(cmd);
}
`;
      const pyCode = `def create_invoice(amount: float, currency: Literal['USD', 'EUR'] = 'USD') -> dict[str, str]:
    """Create a billing invoice."""
    return {"amount": str(amount), "currency": currency}
`;
      await tmp.writeFile('src/orders.ts', tsCode);
      await tmp.writeFile('app/billing.py', pyCode);

      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const sourceFiles = new Map([
        ['src/orders.ts', tsCode],
        ['app/billing.py', pyCode],
      ]);

      // Run Milestone 3 semantic analysis first
      const semanticProvider = new MockProvider({
        responseFactory: (req) => {
          if (req.userPrompt.includes('create_invoice')) {
            return makeSemanticStub('app/billing.py', ['amount', 'currency']);
          }
          if (req.userPrompt.includes('untypedFn')) {
            return makeSemanticStub('src/orders.ts', ['x']);
          }
          return makeSemanticStub('src/orders.ts', ['status', 'limit', 'cursor']);
        },
      });
      const semanticReport = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider: semanticProvider,
      });

      const builtContexts = buildCodeContexts({
        manifest: scan.manifest,
        sourceFiles,
        options: { securityPolicy: { excludeCriticalRisk: false } },
      });

      // Critical-risk function refuses schema & description generation
      const criticalCtx = builtContexts.contexts.find(
        (c) => c.verifiedMetadata.name === 'dangerousRun',
      )!;
      expect(criticalCtx.phase2Assessment.riskLevel).toBe('critical');
      expect(() => suggestSchemasForFunction(criticalCtx)).toThrow(/critical-risk/i);

      const searchCtx = builtContexts.contexts.find(
        (c) => c.verifiedMetadata.name === 'searchOrders',
      )!;
      const searchSemantic = semanticReport.analyses.find(
        (a) => a.functionName === 'searchOrders',
      )!;

      // Schema suggestion for searchOrders
      const { inputSchema, outputSchema } = suggestSchemasForFunction(searchCtx, searchSemantic);
      expect(inputSchema.schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(inputSchema.schema.required).toEqual(['status']);
      expect(inputSchema.schema.properties?.status?.enum).toEqual(['open', 'closed']);
      expect(inputSchema.schema.properties?.cursor?.type).toEqual(['string', 'null']);
      expect(inputSchema.schema.additionalProperties).toBe(false);
      expect(outputSchema.schema).toMatchObject({ type: 'array', items: { type: 'string' } });

      // Unknown type preserved for untypedFn without invalid { type: "unknown" }
      const untypedCtx = builtContexts.contexts.find(
        (c) => c.verifiedMetadata.name === 'untypedFn',
      )!;
      const untypedSchemas = suggestSchemasForFunction(untypedCtx);
      expect(untypedSchemas.inputSchema.schema.properties?.x?.type).toBeUndefined();
      expect(untypedSchemas.inputSchema.certainty).toBe('unknown');

      // Description generation + caching
      const descCache = new AnalysisCache<GeneratedToolDescription>();
      const descProvider = new MockProvider({
        responseFactory: (req) => {
          const isInvoice = req.userPrompt.includes('create_invoice');
          return {
            toolName: isInvoice ? 'create_invoice' : 'search_orders',
            shortDescription: isInvoice
              ? 'Creates a billing invoice in the specified currency.'
              : 'Searches orders filtered by status and pagination cursor.',
            detailedDescription: isInvoice
              ? 'Creates a billing invoice record using the provided amount and currency.'
              : 'Searches customer orders by open/closed status with optional limit and cursor.',
            businessPurpose: isInvoice ? 'Billing invoice creation' : 'Order search',
            whenToUse: isInvoice
              ? 'Use when generating a new customer invoice.'
              : 'Use when listing or filtering orders by status.',
            sideEffects: [],
            authRequirements: 'None observed',
            warnings: [],
            usageConstraints: ['Read-only query'],
            confidence: 90,
            certainty: 'verified',
            assumptions: [],
          };
        },
      });

      const d1 = await generateToolDescription(searchCtx, searchSemantic, {
        provider: descProvider,
        cache: descCache,
      });
      const d2 = await generateToolDescription(searchCtx, searchSemantic, {
        provider: descProvider,
        cache: descCache,
      });
      expect(d1.cached).toBe(false);
      expect(d2.cached).toBe(true);
      expect(descProvider.invocationCount).toBe(1);

      // Batch rejects duplicate tool names
      const invoiceCtx = builtContexts.contexts.find(
        (c) => c.verifiedMetadata.name === 'create_invoice',
      )!;
      const invoiceSemantic = semanticReport.analyses.find(
        (a) => a.functionName === 'create_invoice',
      )!;

      const dupProvider = new MockProvider({
        staticResponse: {
          toolName: 'duplicate_tool',
          shortDescription: 'A valid concise tool description.',
          detailedDescription: 'A sufficiently detailed description for testing duplicates.',
          businessPurpose: 'Testing duplicate detection',
          whenToUse: 'Use in duplicate tool name test.',
          sideEffects: [],
          authRequirements: 'None',
          warnings: [],
          usageConstraints: [],
          confidence: 85,
          certainty: 'verified',
          assumptions: [],
        },
      });
      const batch = await generateToolSpecsBatch(
        [
          { context: searchCtx, semanticAnalysis: searchSemantic },
          { context: invoiceCtx, semanticAnalysis: invoiceSemantic },
        ],
        { provider: dupProvider },
      );
      expect(batch.specs).toHaveLength(1);
      expect(batch.failures).toHaveLength(1);
      expect(batch.failures[0]?.error).toContain('Duplicate tool name');

      // Network upload consent enforced
      const openaiProvider = createAIProvider(
        { provider: 'openai' },
        { env: { OPENAI_API_KEY: 'sk-test-unused-123456' } },
      );
      await expect(
        generateToolDescription(searchCtx, searchSemantic, { provider: openaiProvider }),
      ).rejects.toThrow(/blocked by security policy/i);
    } finally {
      await tmp.cleanup();
    }
  });
});
