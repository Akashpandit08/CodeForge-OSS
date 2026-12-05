import type { ParsedFileResult } from '@codeforge/shared';
import { mapApiRelationships } from './api-relationships.js';
import { analyzeToolCandidates } from './candidate-analyzer.js';
import { analyzeDependencies } from './dependency-analyzer.js';
import { analyzeFunctionRelationships } from './function-relationships.js';
import { detectPatterns } from './pattern-detector.js';
import type { CodeIntelligenceReport } from './types.js';

export function analyzeCodeIntelligence(
  parsedResults: ParsedFileResult[],
): CodeIntelligenceReport {
  const functionRelationships = analyzeFunctionRelationships(parsedResults);
  const dependencies = analyzeDependencies(parsedResults);
  const { databaseInteractions, businessLogicPatterns } = detectPatterns(parsedResults);
  const apiMappings = mapApiRelationships(
    parsedResults,
    functionRelationships,
    databaseInteractions,
  );
  const { toolCandidates, unsafeFunctions } = analyzeToolCandidates({
    parsedResults,
    relationships: functionRelationships,
    dependencies,
    apiMappings,
    databaseInteractions,
  });

  const suitableCandidatesCount = toolCandidates.filter((c) => c.isSuitable).length;

  return {
    version: '2.0',
    functionRelationships,
    dependencies,
    apiMappings,
    databaseInteractions,
    businessLogicPatterns,
    toolCandidates,
    unsafeFunctions,
    summary: {
      totalRelationships: functionRelationships.length,
      internalModuleCount: dependencies.internalModules.length,
      externalPackageCount: dependencies.externalPackages.length,
      circularDependencyCount: dependencies.circularDependencies.length,
      apiMappingsCount: apiMappings.length,
      databaseInteractionCount: databaseInteractions.length,
      businessLogicPatternCount: businessLogicPatterns.length,
      suitableCandidatesCount,
      unsafeFunctionsCount: unsafeFunctions.length,
    },
  };
}
