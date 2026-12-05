import type { CodeIntelligenceReport } from '@codeforge/intelligence';
import type {
  ClassInfo,
  DetectedFramework,
  EndpointInfo,
  FunctionInfo,
  ImportInfo,
  ScannedFileInfo,
  SupportedLanguage,
} from '@codeforge/shared';
import { createStableId } from '@codeforge/shared';
import {
  MANIFEST_SCHEMA_VERSION,
  ProjectManifestSchema,
  type AIAnalysisManifest,
  type McpCandidateEntry,
  type ProjectManifest,
} from './schema.js';

export interface BuildManifestInput {
  projectName: string;
  projectRoot: string;
  languages: SupportedLanguage[];
  frameworks: DetectedFramework[];
  files: ScannedFileInfo[];
  functions: FunctionInfo[];
  classes: ClassInfo[];
  endpoints: EndpointInfo[];
  imports: ImportInfo[];
  intelligence?: CodeIntelligenceReport;
  aiAnalysis?: AIAnalysisManifest;
  startedAt: Date;
  completedAt: Date;
  codeforgeVersion: string;
}

export function buildProjectManifest(input: BuildManifestInput): ProjectManifest {
  const sortedFiles = [...input.files].sort((a, b) => a.path.localeCompare(b.path));
  const sortedFunctions = [...input.functions].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine,
  );
  const sortedClasses = [...input.classes].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine,
  );
  const sortedEndpoints = [...input.endpoints].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
  );
  const sortedImports = [...input.imports].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line,
  );
  const sortedFrameworks = [...input.frameworks].sort(
    (a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id),
  );
  const sortedLanguages = [...new Set(input.languages)].sort();

  const mcpCandidates: McpCandidateEntry[] = sortedFunctions
    .filter((fn) => fn.mcpCandidate?.isCandidate)
    .map((fn) => ({
      id: createStableId('mcp', fn.id),
      functionId: fn.id,
      name: fn.name,
      suggestedToolName: fn.mcpCandidate!.suggestedToolName,
      filePath: fn.filePath,
      language: fn.language,
      confidence: fn.mcpCandidate!.confidence,
      reason: fn.mcpCandidate!.reason,
      parameters: fn.parameters,
      returnType: fn.returnType,
      documentation: fn.documentation,
    }))
    .sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));

  const filesFailed = sortedFiles.filter((f) => f.parseStatus === 'error').length;
  const linesOfCode = sortedFiles.reduce((sum, f) => sum + f.linesOfCode, 0);

  const manifest: ProjectManifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    project: {
      name: input.projectName,
      root: input.projectRoot,
      languages: sortedLanguages,
      frameworks: sortedFrameworks,
    },
    statistics: {
      filesScanned: sortedFiles.length,
      filesFailed,
      linesOfCode,
      functionsFound: sortedFunctions.length,
      classesFound: sortedClasses.length,
      endpointsFound: sortedEndpoints.length,
      importsFound: sortedImports.length,
      mcpCandidatesFound: mcpCandidates.length,
    },
    files: sortedFiles,
    functions: sortedFunctions,
    classes: sortedClasses,
    endpoints: sortedEndpoints,
    imports: sortedImports,
    mcpCandidates,
    intelligence: input.intelligence,
    aiAnalysis: input.aiAnalysis,
    scanMetadata: {
      startedAt: input.startedAt.toISOString(),
      completedAt: input.completedAt.toISOString(),
      durationMs: Math.max(0, input.completedAt.getTime() - input.startedAt.getTime()),
      codeforgeVersion: input.codeforgeVersion,
    },
  };

  return ProjectManifestSchema.parse(manifest);
}
