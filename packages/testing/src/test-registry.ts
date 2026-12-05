import { z } from 'zod';
import { CodeForgeError } from '@codeforge/shared';
import {
  TestAdapterTypeSchema,
  TestCategorySchema,
  TestSeveritySchema,
  type TestCaseDefinition,
  type TestCategory,
} from './types.js';

const TestDefinitionMetadataSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  category: TestCategorySchema,
  severity: TestSeveritySchema.optional(),
  enabled: z.boolean().optional(),
  timeoutMs: z.number().int().positive().optional(),
  toolId: z.string().min(1).optional(),
  adapterType: TestAdapterTypeSchema.optional(),
});

export interface TestFilterOptions {
  categories?: TestCategory[];
  includeDisabled?: boolean;
}

export class TestRegistry {
  private readonly cases = new Map<string, TestCaseDefinition>();

  register(testCase: TestCaseDefinition): void {
    TestDefinitionMetadataSchema.parse(testCase);
    if (typeof testCase.handler !== 'function') {
      throw new CodeForgeError(
        `Test case "${testCase.id}" must provide a handler function`,
        'INVALID_TEST_DEFINITION',
      );
    }
    if (this.cases.has(testCase.id)) {
      throw new CodeForgeError(
        `Duplicate test ID "${testCase.id}" cannot be registered`,
        'DUPLICATE_TEST_ID',
      );
    }
    this.cases.set(testCase.id, testCase);
  }

  get(id: string): TestCaseDefinition | undefined {
    return this.cases.get(id);
  }

  list(filter: TestFilterOptions = {}): TestCaseDefinition[] {
    const categorySet = filter.categories ? new Set(filter.categories) : null;
    const includeDisabled = Boolean(filter.includeDisabled);

    return [...this.cases.values()]
      .filter((tc) => {
        if (!includeDisabled && tc.enabled === false) {
          return false;
        }
        if (categorySet && !categorySet.has(tc.category)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  clear(): void {
    this.cases.clear();
  }
}
