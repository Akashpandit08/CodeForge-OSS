import type { HttpMethod, ParameterInfo, SupportedLanguage } from '@codeforge/shared';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface FunctionRelationship {
  id: string;
  callerId: string;
  callerName: string;
  calleeId: string;
  calleeName: string;
  callType: 'direct' | 'method' | 'cross_file' | 'recursive';
  filePath: string;
  line: number;
}

export interface InternalModuleDependency {
  filePath: string;
  importsFrom: string[];
  importedBy: string[];
}

export interface ExternalPackageDependency {
  name: string;
  language: SupportedLanguage;
  importCount: number;
  files: string[];
}

export interface CircularDependency {
  cycle: string[];
}

export interface DependencyAnalysis {
  internalModules: InternalModuleDependency[];
  externalPackages: ExternalPackageDependency[];
  circularDependencies: CircularDependency[];
}

export interface ApiRelationshipMapping {
  id: string;
  endpointId: string;
  method: HttpMethod;
  path: string;
  controllerName?: string;
  handlerFunctionId?: string;
  handlerName: string;
  serviceFunctionIds: string[];
  databaseInteractions: string[];
  authRequired: boolean;
}

export interface DatabaseInteraction {
  id: string;
  functionId?: string;
  functionName?: string;
  filePath: string;
  line: number;
  pattern: string;
  detail: string;
  operationType: 'read' | 'write' | 'unknown';
}

export interface BusinessLogicPattern {
  id: string;
  functionId?: string;
  functionName?: string;
  filePath: string;
  line: number;
  pattern: string;
  detail: string;
}

export interface ToolCandidateAnalysis {
  candidateId: string;
  functionId: string;
  suggestedToolName: string;
  description: string;
  filePath: string;
  language: SupportedLanguage;
  inputSchemaEvidence: {
    parameters: ParameterInfo[];
    allTyped: boolean;
    requiredCount: number;
    optionalCount: number;
  };
  relationships: {
    calls: string[];
    calledBy: string[];
    endpointIds: string[];
    databaseInteractions: string[];
  };
  score: number;
  confidence: number;
  riskLevel: RiskLevel;
  isSuitable: boolean;
  authRequired: boolean;
  hasSideEffects: boolean;
  selectionReasons: string[];
  warnings: string[];
  rejectionReasons: string[];
}

export interface UnsafeFunctionReport {
  id: string;
  functionId?: string;
  functionName: string;
  filePath: string;
  line: number;
  riskLevel: 'high' | 'critical';
  reasons: string[];
}

export interface CodeIntelligenceReport {
  version: '2.0';
  functionRelationships: FunctionRelationship[];
  dependencies: DependencyAnalysis;
  apiMappings: ApiRelationshipMapping[];
  databaseInteractions: DatabaseInteraction[];
  businessLogicPatterns: BusinessLogicPattern[];
  toolCandidates: ToolCandidateAnalysis[];
  unsafeFunctions: UnsafeFunctionReport[];
  summary: {
    totalRelationships: number;
    internalModuleCount: number;
    externalPackageCount: number;
    circularDependencyCount: number;
    apiMappingsCount: number;
    databaseInteractionCount: number;
    businessLogicPatternCount: number;
    suitableCandidatesCount: number;
    unsafeFunctionsCount: number;
  };
}
