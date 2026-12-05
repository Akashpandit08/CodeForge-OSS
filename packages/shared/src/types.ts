export type SupportedLanguage = 'typescript' | 'python' | 'go' | 'java' | 'rust' | 'csharp';

export type FrameworkId = 'nestjs' | 'express' | 'fastify' | 'fastapi' | 'flask' | 'django';

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PUT'
  | 'PATCH'
  | 'DELETE'
  | 'OPTIONS'
  | 'HEAD'
  | 'ALL';

export interface ParameterInfo {
  name: string;
  type?: string;
  optional: boolean;
  defaultValue?: string;
}

export interface McpCandidateHint {
  isCandidate: boolean;
  confidence: number;
  reason: string;
  suggestedToolName: string;
}

export interface FunctionInfo {
  id: string;
  name: string;
  language: SupportedLanguage;
  filePath: string;
  startLine: number;
  endLine: number;
  parameters: ParameterInfo[];
  returnType?: string;
  isExported: boolean;
  isAsync: boolean;
  decorators: string[];
  documentation?: string;
  className?: string;
  mcpCandidate?: McpCandidateHint;
}

export interface PropertyInfo {
  name: string;
  type?: string;
  visibility?: 'public' | 'private' | 'protected';
  isStatic?: boolean;
  isReadonly?: boolean;
}

export interface ClassInfo {
  id: string;
  name: string;
  language: SupportedLanguage;
  filePath: string;
  startLine: number;
  endLine: number;
  properties: PropertyInfo[];
  methods: FunctionInfo[];
  extends: string[];
  implements: string[];
  decorators: string[];
  isExported: boolean;
  documentation?: string;
}

export interface EndpointInfo {
  id: string;
  method: HttpMethod;
  path: string;
  framework?: FrameworkId;
  controllerName?: string;
  handlerName: string;
  filePath: string;
  line: number;
  parameters: string[];
  language: SupportedLanguage;
}

export interface ImportInfo {
  id: string;
  source: string;
  packageName?: string;
  symbols: string[];
  isRelative: boolean;
  isTypeOnly: boolean;
  filePath: string;
  line: number;
  language: SupportedLanguage;
}

export interface ScannedFileInfo {
  id: string;
  path: string;
  language: SupportedLanguage;
  sizeBytes: number;
  linesOfCode: number;
  parseStatus: 'success' | 'error' | 'skipped';
  parseError?: string;
}

export interface DetectedFramework {
  id: FrameworkId;
  name: string;
  language: SupportedLanguage;
  confidence: number;
  evidence: string[];
}

export interface CallSiteInfo {
  callerName?: string;
  callerClassName?: string;
  calleeName: string;
  receiver?: string;
  filePath: string;
  line: number;
}

export interface CodeSignalInfo {
  kind: 'database' | 'auth' | 'side_effect' | 'unsafe' | 'business_logic';
  pattern: string;
  detail: string;
  functionName?: string;
  className?: string;
  filePath: string;
  line: number;
}

export interface ParsedFileResult {
  file: ScannedFileInfo;
  functions: FunctionInfo[];
  classes: ClassInfo[];
  endpoints: EndpointInfo[];
  imports: ImportInfo[];
  warnings: string[];
  callSites?: CallSiteInfo[];
  signals?: CodeSignalInfo[];
}

export interface LanguageParser {
  readonly language: SupportedLanguage;
  readonly supportedExtensions: readonly string[];
  canParse(filePath: string): boolean;
  parse(filePath: string, content: string): Promise<ParsedFileResult>;
}

export interface ScanProgressEvent {
  phase: 'discovering' | 'parsing' | 'detecting' | 'building';
  current: number;
  total: number;
  message: string;
}

export type ScanProgressCallback = (event: ScanProgressEvent) => void;
