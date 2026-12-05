import type {
  BusinessCapabilitySummary,
  BusinessOperationCategory,
  EvidenceReference,
  SemanticFunctionAnalysis,
} from './semantic-types.js';

export function aggregateBusinessLogic(
  analyses: SemanticFunctionAnalysis[],
): BusinessCapabilitySummary[] {
  const byCategory = new Map<
    BusinessOperationCategory,
    {
      functionIds: Set<string>;
      verifiedCount: number;
      inferredCount: number;
      evidenceRefs: EvidenceReference[];
    }
  >();

  for (const item of analyses) {
    for (const op of item.analysis.businessOperations) {
      const existing = byCategory.get(op.category) ?? {
        functionIds: new Set<string>(),
        verifiedCount: 0,
        inferredCount: 0,
        evidenceRefs: [],
      };
      existing.functionIds.add(item.functionId);
      if (op.certainty === 'verified') {
        existing.verifiedCount += 1;
      } else if (op.certainty === 'inferred') {
        existing.inferredCount += 1;
      }
      existing.evidenceRefs.push(...op.evidenceRefs);
      byCategory.set(op.category, existing);
    }
  }

  return [...byCategory.entries()]
    .map(([category, data]) => ({
      category,
      functionIds: [...data.functionIds].sort(),
      verifiedCount: data.verifiedCount,
      inferredCount: data.inferredCount,
      evidenceRefs: data.evidenceRefs,
    }))
    .sort((a, b) => b.functionIds.length - a.functionIds.length || a.category.localeCompare(b.category));
}
