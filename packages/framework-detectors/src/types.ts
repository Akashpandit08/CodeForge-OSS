import type {
  DetectedFramework,
  FrameworkId,
  ParsedFileResult,
  SupportedLanguage,
} from '@codeforge/shared';

export interface DetectorConfigFile {
  name: string;
  relativePath: string;
  content: string;
}

export interface FrameworkDetectionContext {
  configFiles: DetectorConfigFile[];
  parsedResults: ParsedFileResult[];
}

export interface FrameworkDetector {
  readonly id: FrameworkId;
  readonly name: string;
  readonly language: SupportedLanguage;
  detect(context: FrameworkDetectionContext): DetectedFramework | null;
}
