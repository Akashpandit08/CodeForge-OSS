import type { ApprovalStatus, BlueprintRiskLevel } from '@codeforge/mcp-generator';
import type {
  TestAdapterType,
  TestResult,
  TestSeverity,
  TestSummary,
} from '../types.js';

export type E2ETargetMode = 'source_project' | 'generated_project';

export interface E2ERunOptions {
  projectPath?: string;
  generatedProjectPath?: string;
  includeHighRisk?: boolean;
  useMockAi?: boolean;
  concurrency?: number;
  timeoutMs?: number;
  severityThreshold?: TestSeverity;
  failOnWarning?: boolean;
  signal?: AbortSignal;
  directTargetPaths?: Record<string, string>;
  pythonTargetModules?: Record<string, string>;
}

export interface E2EToolSummary {
  toolId: string;
  toolName: string;
  adapterType: TestAdapterType;
  riskLevel: BlueprintRiskLevel;
  approvalStatus: ApprovalStatus;
  suitable: boolean;
  registeredInGeneratedServer: boolean;
}

export interface E2EGeneratedProjectValidation {
  valid: boolean;
  checkedFiles: string[];
  errors: string[];
  warnings: string[];
  registeredToolNames: string[];
}

export interface E2EGroupCounts {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  errors: number;
}

export interface E2EConsolidatedReport {
  mode: E2ETargetMode;
  targetPath: string;
  summary: TestSummary;
  byCategory: Record<string, E2EGroupCounts>;
  byAdapterType: Record<string, E2EGroupCounts>;
  tools: E2EToolSummary[];
  generatedProjectValidation: E2EGeneratedProjectValidation;
  results: TestResult[];
  thresholdExceeded: boolean;
  warnings: string[];
  generatedAt: string;
}
