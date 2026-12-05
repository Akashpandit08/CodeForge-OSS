import type { ToolBlueprint } from '../types.js';

export interface GeneratedFile {
  path: string;
  content: string;
}

export interface EmitProjectOptions {
  projectName?: string;
  serverVersion?: string;
  allowHighRisk?: boolean;
  /**
   * Explicit module import paths for direct_typescript tools, keyed by sourceFunctionId
   * or sourceFilePath. If omitted for a direct_typescript blueprint, the tool is skipped
   * rather than guessing an import path.
   */
  directTargetPaths?: Record<string, string>;
  /**
   * Explicit Python module paths (e.g. "app.calc") for python_subprocess tools,
   * keyed by sourceFunctionId or sourceFilePath. Never guessed.
   */
  pythonTargetModules?: Record<string, string>;
}

export interface SkippedToolEmission {
  toolName: string;
  sourceFunctionId: string;
  reason: string;
}

export interface GeneratedMcpProject {
  projectName: string;
  files: GeneratedFile[];
  registeredTools: ToolBlueprint[];
  skippedTools: SkippedToolEmission[];
  warnings: string[];
}
