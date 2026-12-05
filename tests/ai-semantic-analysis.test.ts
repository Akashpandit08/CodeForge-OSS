import { describe, expect, it } from 'vitest';
import {
  AIProviderError,
  AnalysisCache,
  MockProvider,
  analyzeSemantics,
  createAIProvider,
  type SemanticFunctionAnalysis,
  type SemanticFunctionOutput,
} from '@codeforge/ai-engine';
import { scanProject } from '@codeforge/core';
import { createTempProject } from '@codeforge/testing';

function buildValidSemanticOutput(
  overrides: Partial<SemanticFunctionOutput> = {},
): SemanticFunctionOutput {
  return {
    purpose: 'Fetches a customer record from the database.',
    problemSolved: 'Provides typed lookup of customer records by ID.',
    parameterMeanings: [
      { name: 'customerId', meaning: 'Unique customer identifier', certainty: 'verified' },
    ],
    returnMeaning: {
      description: 'Customer record or null if not found',
      certainty: 'verified',
    },
    internalOperations: ['Queries customer repository by ID'],
    dependenciesAndCalls: ['prisma.customer.findUnique'],
    authRequirements: {
      required: true,
      detail: 'Requires authenticated caller context',
      certainty: 'inferred',
    },
    databaseInteractions: {
      present: true,
      detail: 'Reads from customer table via Prisma',
      certainty: 'verified',
    },
    externalApiInteractions: {
      present: false,
      detail: 'No external HTTP calls observed',
      certainty: 'verified',
    },
    sideEffects: [],
    errorHandling: {
      detail: 'Propagates database errors to caller',
      certainty: 'inferred',
    },
    businessOperations: [
      {
        category: 'crud_operations',
        certainty: 'verified',
        rationale: 'Performs a database read lookup on customer records',
        evidenceRefs: [
          { filePath: 'src/customers.ts', startLine: 5, note: 'Calls prisma.customer.findUnique' },
        ],
      },
    ],
    assumptions: ['Assumes Prisma client is initialized'],
    unknowns: ['Exact error retry behavior in caller'],
    evidenceRefs: [
      { filePath: 'src/customers.ts', startLine: 4, note: 'Function signature and docstring' },
    ],
    confidence: 88,
    warnings: [],
    ...overrides,
  };
}

describe('Phase 3 – Milestone 3: Semantic AI Analysis', () => {
  it('analyzes TypeScript and Python functions, aggregates business operations, and preserves critical-risk exclusions', async () => {
    const tmp = await createTempProject('codeforge-m3-');
    try {
      const tsCode = `const prisma = { customer: { findUnique: async (q: unknown) => q } };

/**
 * Look up a customer by unique ID.
 */
export async function getCustomer(customerId: string): Promise<unknown> {
  return prisma.customer.findUnique({ where: { id: customerId } });
}

export function unsafeExec(cmd: string): void {
  eval(cmd);
}
`;
      const pyCode = `def calculate_discount(price: float, rate: float) -> float:
    """Compute discounted price."""
    return price * (1.0 - rate)
`;
      await tmp.writeFile('src/customers.ts', tsCode);
      await tmp.writeFile('app/pricing.py', pyCode);

      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const sourceFiles = new Map([
        ['src/customers.ts', tsCode],
        ['app/pricing.py', pyCode],
      ]);

      const provider = new MockProvider({
        responseFactory: (req) => {
          if (req.userPrompt.includes('calculate_discount')) {
            return buildValidSemanticOutput({
              purpose: 'Calculates a discounted price from base price and rate.',
              problemSolved: 'Applies percentage discount rules.',
              parameterMeanings: [
                { name: 'price', meaning: 'Base item price', certainty: 'verified' },
                { name: 'rate', meaning: 'Discount fraction', certainty: 'verified' },
              ],
              databaseInteractions: {
                present: false,
                detail: 'Pure calculation without DB access',
                certainty: 'verified',
              },
              businessOperations: [
                {
                  category: 'calculations',
                  certainty: 'verified',
                  rationale: 'Performs arithmetic discount calculation',
                  evidenceRefs: [
                    { filePath: 'app/pricing.py', startLine: 3, note: 'Return expression' },
                  ],
                },
              ],
              evidenceRefs: [{ filePath: 'app/pricing.py', startLine: 1, note: 'Function def' }],
              confidence: 92,
            });
          }
          return buildValidSemanticOutput();
        },
      });

      const cache = new AnalysisCache<SemanticFunctionAnalysis>();

      const report1 = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider,
        cache,
      });

      expect(report1.stats.analyzedCount).toBe(2);
      expect(report1.stats.cachedCount).toBe(0);
      expect(report1.stats.failedCount).toBe(0);
      expect(report1.skipped.some((s) => s.reason.includes('critical-risk'))).toBe(true);
      expect(report1.analyses.some((a) => a.functionName === 'unsafeExec')).toBe(false);

      const tsAnalysis = report1.analyses.find((a) => a.functionName === 'getCustomer');
      expect(tsAnalysis?.preservedPhase2Assessment.riskLevel).toBe('low');
      expect(tsAnalysis?.analysis.databaseInteractions.present).toBe(true);

      const pyAnalysis = report1.analyses.find((a) => a.functionName === 'calculate_discount');
      expect(pyAnalysis?.language).toBe('python');
      expect(pyAnalysis?.analysis.confidence).toBe(92);

      expect(report1.businessCapabilities.map((c) => c.category)).toContain('crud_operations');
      expect(report1.businessCapabilities.map((c) => c.category)).toContain('calculations');

      // Second run hits cache with 0 additional provider invocations
      const callsBefore = provider.invocationCount;
      const report2 = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider,
        cache,
      });
      expect(provider.invocationCount).toBe(callsBefore);
      expect(report2.stats.cachedCount).toBe(2);

      // Changing model invalidates cache
      const providerDifferentModel = new MockProvider({
        model: 'mock-v2',
        responseFactory: provider['responseFactory'],
      });
      const report3 = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider: providerDifferentModel,
        cache,
      });
      expect(report3.stats.cachedCount).toBe(0);
      expect(providerDifferentModel.invocationCount).toBe(2);
    } finally {
      await tmp.cleanup();
    }
  });

  it('rejects invalid AI output, hallucinated files/lines/params, and downgrades unverified claims', async () => {
    const tmp = await createTempProject('codeforge-m3-val-');
    try {
      const code = `export function greet(name: string): string {
  return \`Hello \${name}\`;
}
`;
      await tmp.writeFile('src/greet.ts', code);
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const sourceFiles = new Map([['src/greet.ts', code]]);

      // 1. Hallucinated file path
      const badFileProvider = new MockProvider({
        staticResponse: buildValidSemanticOutput({
          parameterMeanings: [{ name: 'name', meaning: 'User name', certainty: 'verified' }],
          businessOperations: [],
          evidenceRefs: [{ filePath: 'src/nonexistent.ts', startLine: 1, note: 'Hallucinated' }],
        }),
      });
      const rBadFile = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider: badFileProvider,
      });
      expect(rBadFile.stats.failedCount).toBe(1);
      expect(rBadFile.failures[0]?.code).toBe('INVALID_RESPONSE');

      // 2. Hallucinated parameter name
      const badParamProvider = new MockProvider({
        staticResponse: buildValidSemanticOutput({
          parameterMeanings: [{ name: 'inventedParam', meaning: 'Fake', certainty: 'verified' }],
          businessOperations: [],
          evidenceRefs: [{ filePath: 'src/greet.ts', startLine: 1, note: 'Valid line' }],
        }),
      });
      const rBadParam = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider: badParamProvider,
      });
      expect(rBadParam.stats.failedCount).toBe(1);

      // 3. Invalid Zod schema (unexpected property + out-of-range confidence)
      const badSchemaProvider = new MockProvider({
        staticResponse: {
          ...buildValidSemanticOutput({
            parameterMeanings: [{ name: 'name', meaning: 'Name', certainty: 'verified' }],
            businessOperations: [],
            evidenceRefs: [{ filePath: 'src/greet.ts', startLine: 1, note: 'Ok' }],
            confidence: 150,
          }),
          extraUnexpectedField: true,
        },
      });
      const rBadSchema = await analyzeSemantics({
        manifest: scan.manifest,
        sourceFiles,
        provider: badSchemaProvider,
      });
      expect(rBadSchema.stats.failedCount).toBe(1);

      // 4. Verified business operation without evidenceRefs is downgraded to inferred, and missing snippet caps confidence
      const downgradeProvider = new MockProvider({
        staticResponse: buildValidSemanticOutput({
          parameterMeanings: [{ name: 'name', meaning: 'Name', certainty: 'verified' }],
          businessOperations: [
            {
              category: 'messaging_notifications',
              certainty: 'verified',
              rationale: 'Greeting message',
              evidenceRefs: [],
            },
          ],
          evidenceRefs: [{ filePath: 'src/greet.ts', startLine: 1, note: 'Signature' }],
          confidence: 95,
        }),
      });
      const rDowngrade = await analyzeSemantics({
        manifest: scan.manifest,
        // Omit sourceFiles -> snippetAvailable: false -> caps confidence at 60
        provider: downgradeProvider,
      });
      expect(rDowngrade.stats.analyzedCount).toBe(1);
      expect(rDowngrade.analyses[0]?.analysis.businessOperations[0]?.certainty).toBe('inferred');
      expect(rDowngrade.analyses[0]?.analysis.confidence).toBe(60);
      expect(rDowngrade.analyses[0]?.validationWarnings.length).toBeGreaterThanOrEqual(2);
    } finally {
      await tmp.cleanup();
    }
  });

  it('records provider errors gracefully and enforces network-upload consent', async () => {
    const tmp = await createTempProject('codeforge-m3-sec-');
    try {
      const code = `export function ping(): string { return 'pong'; }`;
      await tmp.writeFile('src/ping.ts', code);
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });

      // Network upload blocked by default for OpenAI
      const openaiProvider = createAIProvider(
        { provider: 'openai' },
        { env: { OPENAI_API_KEY: 'sk-test-unused-123456' } },
      );
      await expect(
        analyzeSemantics({
          manifest: scan.manifest,
          provider: openaiProvider,
        }),
      ).rejects.toThrow(/blocked by security policy/i);

      // Provider error captured in failures[]
      const failingMock = new MockProvider({
        simulatedError: new AIProviderError({
          message: 'Upstream timeout',
          provider: 'mock',
          errorCode: 'TIMEOUT',
          retryable: true,
        }),
      });
      const res = await analyzeSemantics({
        manifest: scan.manifest,
        provider: failingMock,
      });
      expect(res.stats.failedCount).toBe(1);
      expect(res.failures[0]?.code).toBe('TIMEOUT');
    } finally {
      await tmp.cleanup();
    }
  });
});
