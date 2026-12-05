import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  CODEFORGE_DIR,
  ConfigError,
  createDefaultConfig,
  createLogger,
  createStableId,
  isPathInsideRoot,
  loadConfig,
  loadGlobalConfig,
  resolveEffectiveAIConfig,
  saveConfig,
  type CodeForgeConfig,
  type Logger,
  type ParsedFileResult,
  type ScanProgressCallback,
  type SupportedLanguage,
} from '@codeforge/shared';
import {
  buildProjectManifest,
  readManifest,
  writeManifest,
  type AIAnalysisManifest,
  type ProjectManifest,
} from '@codeforge/manifest';
import {
  AnalysisCache,
  FallbackAIProvider,
  MockProvider,
  SecurityPolicyConfigSchema,
  analyzeSemantics,
  applySmartNaming,
  assertProviderUploadAllowed,
  buildCodeContexts,
  createAIProvider,
  generateToolSpecsBatch,
  getAIProviderPreset,
  resolveApiKeyWithStore,
  resolveStageModelConfig,
  toAIProviderConfig,
  validateProviderCredentials,
  type AIProvider,
  type AIProviderName,
  type GeneratedToolDescription,
  type SemanticFunctionAnalysis,
} from '@codeforge/ai-engine';
import {
  buildToolBlueprints,
  emitTypeScriptMcpProject,
  validateGeneratedMcpProject,
  writeGeneratedMcpProject,
  type SkippedToolEmission,
} from '@codeforge/mcp-generator';
import {
  SURFACE_CACHE_VERSION,
  ScanInterruptedError,
  computeScannerConfigFingerprint,
  getSurfaceCachePath,
  hashSourceFingerprint,
  loadSurfaceCache,
  saveSurfaceCacheAtomic,
  withSurfaceCacheLock,
  type SurfaceCacheEntry,
} from './surface-cache.js';
import { ProjectScanner, type SkippedFile } from '@codeforge/scanner';
import { FrameworkDetectorRegistry } from '@codeforge/framework-detectors';
import { analyzeCodeIntelligence } from '@codeforge/intelligence';
import { ParserRegistry } from './parser-registry.js';

export const CODEFORGE_VERSION = '0.1.0';
const METADATA_FILE_NAME = 'metadata.json';

export interface ProjectMetadata {
  projectName: string;
  initializedAt: string;
  lastScanAt?: string;
  lastScanStatus?: 'success' | 'partial' | 'failed' | 'never_scanned';
  lastDurationMs?: number;
}

export interface InitProjectOptions {
  projectRoot: string;
  projectName?: string;
  force?: boolean;
}

export interface InitProjectResult {
  projectRoot: string;
  projectName: string;
  configPath: string;
  metadataPath: string;
  config: CodeForgeConfig;
  alreadyInitialized: boolean;
}

export interface ScanProjectOptions {
  projectRoot: string;
  languages?: SupportedLanguage[];
  verbose?: boolean;
  saveManifest?: boolean;
  discover?: boolean;
  resume?: boolean;
  verifyContent?: boolean;
  maxTimeMs?: number;
  useSurfaceCache?: boolean;
  onBeforeParseFile?: (relativePath: string) => void | Promise<void>;
  signal?: AbortSignal;
  onProgress?: ScanProgressCallback;
  logger?: Logger;
}

export interface ScanCacheStats {
  reusedFiles: number;
  reparsedFiles: number;
  deletedFiles: number;
  totalFiles: number;
  filesRead?: number;
  filesHashed?: number;
  filesMetadataSkipped?: number;
}

export interface ScanProjectResult {
  manifest: ProjectManifest;
  manifestPath?: string;
  surfaceCachePath?: string;
  cacheStats?: ScanCacheStats;
  warnings: string[];
  skippedFiles: SkippedFile[];
}

export interface ProjectInfoSummary {
  initialized: boolean;
  projectName: string;
  projectRoot: string;
  languages: SupportedLanguage[];
  frameworks: string[];
  filesCount: number;
  functionsCount: number;
  classesCount: number;
  endpointsCount: number;
  mcpCandidatesCount: number;
  lastScanStatus: string;
  lastScanAt?: string;
}

async function detectProjectName(projectRoot: string): Promise<string> {
  try {
    const pkgRaw = await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { name?: string };
    if (pkg.name && pkg.name.trim().length > 0) {
      return pkg.name.trim();
    }
  } catch {
    // Ignore missing/invalid package.json
  }

  try {
    const pyprojectRaw = await fs.readFile(path.join(projectRoot, 'pyproject.toml'), 'utf8');
    const match = pyprojectRaw.match(/^\s*name\s*=\s*["']([^"']+)["']/m);
    if (match?.[1]) {
      return match[1].trim();
    }
  } catch {
    // Ignore missing pyproject.toml
  }

  return path.basename(projectRoot) || 'codeforge-project';
}

async function readMetadata(projectRoot: string): Promise<ProjectMetadata | null> {
  const metaPath = path.join(projectRoot, CODEFORGE_DIR, METADATA_FILE_NAME);
  try {
    const raw = await fs.readFile(metaPath, 'utf8');
    return JSON.parse(raw) as ProjectMetadata;
  } catch {
    return null;
  }
}

async function writeMetadata(projectRoot: string, metadata: ProjectMetadata): Promise<string> {
  const dirPath = path.join(projectRoot, CODEFORGE_DIR);
  const metaPath = path.join(dirPath, METADATA_FILE_NAME);
  await fs.mkdir(dirPath, { recursive: true });
  await fs.writeFile(metaPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
  return metaPath;
}

export async function initProject(options: InitProjectOptions): Promise<InitProjectResult> {
  const resolvedRoot = path.resolve(options.projectRoot);
  const rootStat = await fs.stat(resolvedRoot).catch((err) => {
    throw new ConfigError(`Cannot access project root: ${resolvedRoot}`, err);
  });
  if (!rootStat.isDirectory()) {
    throw new ConfigError(`Project root is not a directory: ${resolvedRoot}`);
  }

  const existingConfig = await loadConfig(resolvedRoot);
  const projectName = options.projectName ?? (await detectProjectName(resolvedRoot));

  if (existingConfig && !options.force) {
    const metaPath = path.join(resolvedRoot, CODEFORGE_DIR, METADATA_FILE_NAME);
    return {
      projectRoot: resolvedRoot,
      projectName: existingConfig.projectName,
      configPath: path.join(resolvedRoot, CODEFORGE_DIR, 'config.json'),
      metadataPath: metaPath,
      config: existingConfig,
      alreadyInitialized: true,
    };
  }

  const config = createDefaultConfig(projectName);
  const configPath = await saveConfig(resolvedRoot, config);
  const metadata: ProjectMetadata = {
    projectName,
    initializedAt: new Date().toISOString(),
    lastScanStatus: 'never_scanned',
  };
  const metadataPath = await writeMetadata(resolvedRoot, metadata);

  return {
    projectRoot: resolvedRoot,
    projectName,
    configPath,
    metadataPath,
    config,
    alreadyInitialized: false,
  };
}

export async function scanProject(options: ScanProjectOptions): Promise<ScanProjectResult> {
  const startedAt = new Date();
  const resolvedRoot = path.resolve(options.projectRoot);
  const loadedConfig = await loadConfig(resolvedRoot);
  const projectName = loadedConfig?.projectName ?? (await detectProjectName(resolvedRoot));
  const baseConfig = loadedConfig ?? createDefaultConfig(projectName);

  const effectiveLanguages = options.languages ?? baseConfig.languages;
  const verbose = options.verbose ?? baseConfig.verbose;
  const logger = options.logger ?? createLogger(verbose ? 'debug' : 'warn');

  const useSurfaceCache = options.useSurfaceCache !== false;
  const configFingerprint = computeScannerConfigFingerprint({
    languages: effectiveLanguages,
    scanDirs: baseConfig.scanDirs,
    ignoredDirs: baseConfig.ignoredDirs,
    maxFileSizeBytes: baseConfig.maxFileSizeBytes,
  });

  let knownFileMetadata: Map<string, { sizeBytes: number; mtimeMs?: number }> | undefined;
  if (useSurfaceCache && !options.verifyContent && (options.discover || options.resume)) {
    const preloaded = await loadSurfaceCache(resolvedRoot);
    const preCache = preloaded.cache;
    if (
      preCache &&
      preCache.codeforgeVersion === CODEFORGE_VERSION &&
      preCache.configFingerprint === configFingerprint
    ) {
      knownFileMetadata = new Map();
      const pendingSet =
        options.resume && preCache.status === 'partial'
          ? new Set(preCache.pendingFiles)
          : undefined;
      for (const [relPath, entry] of Object.entries(preCache.files)) {
        if (pendingSet?.has(relPath)) continue;
        knownFileMetadata.set(relPath, {
          sizeBytes: entry.sizeBytes,
          mtimeMs: entry.mtimeMs,
        });
      }
    }
  }

  const scanner = new ProjectScanner(logger);
  const discovery = await scanner.discover({
    projectRoot: resolvedRoot,
    scanDirs: baseConfig.scanDirs,
    ignoredDirs: baseConfig.ignoredDirs,
    languages: effectiveLanguages,
    maxFileSizeBytes: baseConfig.maxFileSizeBytes,
    knownFileMetadata,
    verifyContent: Boolean(options.verifyContent),
    signal: options.signal,
    onProgress: options.onProgress,
    logger,
  });

  const parserRegistry = new ParserRegistry();
  const parsedResults: ParsedFileResult[] = [];
  const warnings = [...discovery.warnings];
  const sortedFiles = [...discovery.files].sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath),
  );
  const totalFiles = sortedFiles.length;
  let reusedFiles = 0;
  let reparsedFiles = 0;
  let deletedFiles = 0;
  let filesRead = discovery.stats?.filesRead ?? totalFiles;
  let filesHashed = 0;
  const filesMetadataSkipped = discovery.stats?.filesMetadataSkipped ?? 0;
  let surfaceCachePath: string | undefined;

  const runIncrementalParse = async (): Promise<void> => {
    const loadedCache = useSurfaceCache ? await loadSurfaceCache(resolvedRoot) : { cache: null };
    if (loadedCache.warning) {
      warnings.push(loadedCache.warning);
    }

    let activeCache = loadedCache.cache;
    if (activeCache) {
      if (activeCache.codeforgeVersion !== CODEFORGE_VERSION) {
        warnings.push(
          `Surface cache version mismatch (cached=${activeCache.codeforgeVersion}, current=${CODEFORGE_VERSION}); invalidating cache.`,
        );
        activeCache = null;
      } else if (activeCache.configFingerprint !== configFingerprint) {
        warnings.push('Scanner configuration changed since last scan; invalidating surface cache.');
        activeCache = null;
      }
    }

    const previousFiles = activeCache?.files ?? {};
    const currentPathSet = new Set(sortedFiles.map((f) => f.relativePath));
    for (const cachedPath of Object.keys(previousFiles)) {
      if (!currentPathSet.has(cachedPath)) {
        deletedFiles += 1;
      }
    }

    const updatedCacheFiles: Record<string, SurfaceCacheEntry> = {};

    for (let i = 0; i < totalFiles; i += 1) {
      const file = sortedFiles[i]!;
      const timeExceeded =
        options.maxTimeMs !== undefined &&
        Date.now() - startedAt.getTime() >= options.maxTimeMs;

      if (options.signal?.aborted || timeExceeded) {
        const pendingFiles = sortedFiles.slice(i).map((f) => f.relativePath);
        if (useSurfaceCache) {
          surfaceCachePath = await saveSurfaceCacheAtomic(resolvedRoot, {
            version: SURFACE_CACHE_VERSION,
            codeforgeVersion: CODEFORGE_VERSION,
            configFingerprint,
            status: 'partial',
            updatedAt: new Date().toISOString(),
            pendingFiles,
            files: updatedCacheFiles,
          });
          const existingMeta = await readMetadata(resolvedRoot);
          await writeMetadata(resolvedRoot, {
            projectName,
            initializedAt: existingMeta?.initializedAt ?? new Date().toISOString(),
            lastScanAt: new Date().toISOString(),
            lastScanStatus: 'partial',
            lastDurationMs: Date.now() - startedAt.getTime(),
          });
        }
        throw new ScanInterruptedError({
          message: timeExceeded
            ? `Scan paused after reaching --max-time (${options.maxTimeMs}ms): ${parsedResults.length} file(s) completed, ${pendingFiles.length} pending. Re-run with --resume to continue.`
            : `Scan interrupted: ${parsedResults.length} file(s) completed, ${pendingFiles.length} pending. Re-run with --resume to continue.`,
          completedCount: parsedResults.length,
          pendingCount: pendingFiles.length,
          surfaceCachePath: surfaceCachePath ?? getSurfaceCachePath(resolvedRoot),
        });
      }

      const cachedEntry = previousFiles[file.relativePath];
      const notPendingInPartial =
        !options.resume ||
        activeCache?.status !== 'partial' ||
        !activeCache.pendingFiles.includes(file.relativePath);

      if (file.contentSkipped && useSurfaceCache && cachedEntry !== undefined && notPendingInPartial) {
        reusedFiles += 1;
        parsedResults.push(cachedEntry.parsed);
        updatedCacheFiles[file.relativePath] = cachedEntry;
        continue;
      }

      let fileContent = file.content;
      if (file.contentSkipped) {
        fileContent = await fs.readFile(file.absolutePath, 'utf8');
        filesRead += 1;
      }

      const sha256 = hashSourceFingerprint(fileContent);
      filesHashed += 1;
      const canReuse =
        useSurfaceCache &&
        cachedEntry !== undefined &&
        cachedEntry.sha256 === sha256 &&
        notPendingInPartial;

      if (canReuse) {
        reusedFiles += 1;
        parsedResults.push(cachedEntry.parsed);
        updatedCacheFiles[file.relativePath] =
          cachedEntry.mtimeMs === file.mtimeMs
            ? cachedEntry
            : { ...cachedEntry, mtimeMs: file.mtimeMs };
        continue;
      }

      if (options.onBeforeParseFile) {
        await options.onBeforeParseFile(file.relativePath);
      }

      options.onProgress?.({
        phase: 'parsing',
        current: i + 1,
        total: totalFiles,
        message: `Parsing ${file.relativePath}`,
      });

      const parser = parserRegistry.getByLanguage(file.language);
      if (!parser) {
        warnings.push(`No parser registered for language ${file.language}: ${file.relativePath}`);
        continue;
      }

      reparsedFiles += 1;
      try {
        const result = await parser.parse(file.relativePath, fileContent);
        parsedResults.push(result);
        updatedCacheFiles[file.relativePath] = {
          sha256,
          sizeBytes: file.sizeBytes,
          mtimeMs: file.mtimeMs,
          parsed: result,
        };
        for (const w of result.warnings) {
          warnings.push(`${file.relativePath}: ${w}`);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        warnings.push(`Failed to parse ${file.relativePath}: ${message}`);
        const errorResult: ParsedFileResult = {
          file: {
            id: createStableId('file', file.relativePath),
            path: file.relativePath,
            language: file.language,
            sizeBytes: file.sizeBytes,
            linesOfCode: fileContent.split(/\r?\n/).length,
            parseStatus: 'error',
            parseError: message,
          },
          functions: [],
          classes: [],
          endpoints: [],
          imports: [],
          warnings: [message],
        };
        parsedResults.push(errorResult);
        updatedCacheFiles[file.relativePath] = {
          sha256,
          sizeBytes: file.sizeBytes,
          mtimeMs: file.mtimeMs,
          parsed: errorResult,
        };
      }
    }

    if (useSurfaceCache) {
      surfaceCachePath = await saveSurfaceCacheAtomic(resolvedRoot, {
        version: SURFACE_CACHE_VERSION,
        codeforgeVersion: CODEFORGE_VERSION,
        configFingerprint,
        status: 'complete',
        updatedAt: new Date().toISOString(),
        pendingFiles: [],
        files: updatedCacheFiles,
      });
    }
  };

  if (useSurfaceCache) {
    await withSurfaceCacheLock(resolvedRoot, runIncrementalParse);
  } else {
    await runIncrementalParse();
  }

  options.onProgress?.({
    phase: 'detecting',
    current: 1,
    total: 1,
    message: 'Detecting frameworks',
  });

  const detectorRegistry = new FrameworkDetectorRegistry();
  const frameworks = baseConfig.frameworkDetection.enabled
    ? detectorRegistry.detectAll(
        {
          configFiles: discovery.configFiles,
          parsedResults,
        },
        baseConfig.frameworkDetection.minConfidence,
      )
    : [];

  options.onProgress?.({
    phase: 'building',
    current: 1,
    total: 1,
    message: 'Analyzing code intelligence & building manifest',
  });

  const intelligence = analyzeCodeIntelligence(parsedResults);
  const detectedLanguages = [...new Set(parsedResults.map((r) => r.file.language))];
  const completedAt = new Date();

  const manifest = buildProjectManifest({
    projectName,
    projectRoot: '.',
    languages: detectedLanguages,
    frameworks,
    files: parsedResults.map((r) => r.file),
    functions: parsedResults.flatMap((r) => r.functions),
    classes: parsedResults.flatMap((r) => r.classes),
    endpoints: parsedResults.flatMap((r) => r.endpoints),
    imports: parsedResults.flatMap((r) => r.imports),
    intelligence,
    startedAt,
    completedAt,
    codeforgeVersion: CODEFORGE_VERSION,
  });

  let manifestPath: string | undefined;
  if (options.saveManifest !== false) {
    manifestPath = await writeManifest(resolvedRoot, manifest, baseConfig.output.manifestPath);
    const existingMeta = await readMetadata(resolvedRoot);
    await writeMetadata(resolvedRoot, {
      projectName,
      initializedAt: existingMeta?.initializedAt ?? completedAt.toISOString(),
      lastScanAt: completedAt.toISOString(),
      lastScanStatus: manifest.statistics.filesFailed > 0 ? 'partial' : 'success',
      lastDurationMs: manifest.scanMetadata.durationMs,
    });
  }

  return {
    manifest,
    manifestPath,
    surfaceCachePath,
    cacheStats: {
      reusedFiles,
      reparsedFiles,
      deletedFiles,
      totalFiles,
      filesRead,
      filesHashed,
      filesMetadataSkipped,
    },
    warnings,
    skippedFiles: discovery.skippedFiles,
  };
}

export async function getProjectInfo(projectRoot: string): Promise<ProjectInfoSummary> {
  const resolvedRoot = path.resolve(projectRoot);
  const config = await loadConfig(resolvedRoot);
  const metadata = await readMetadata(resolvedRoot);
  const manifest = await readManifest(resolvedRoot, config?.output.manifestPath).catch(() => null);

  const projectName =
    manifest?.project.name ??
    config?.projectName ??
    metadata?.projectName ??
    (await detectProjectName(resolvedRoot));

  return {
    initialized: Boolean(config),
    projectName,
    projectRoot: resolvedRoot,
    languages: manifest?.project.languages ?? [],
    frameworks: manifest?.project.frameworks.map((f) => `${f.name} (${Math.round(f.confidence * 100)}%)`) ?? [],
    filesCount: manifest?.statistics.filesScanned ?? 0,
    functionsCount: manifest?.statistics.functionsFound ?? 0,
    classesCount: manifest?.statistics.classesFound ?? 0,
    endpointsCount: manifest?.statistics.endpointsFound ?? 0,
    mcpCandidatesCount: manifest?.statistics.mcpCandidatesFound ?? 0,
    lastScanStatus: metadata?.lastScanStatus ?? (manifest ? 'success' : 'never_scanned'),
    lastScanAt: metadata?.lastScanAt ?? manifest?.scanMetadata.completedAt,
  };
}

export interface AnalyzeProjectOptions {
  projectRoot: string;
  ai?: boolean;
  provider?: AIProviderName;
  model?: string;
  baseUrl?: string;
  apiKeyEnvVar?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  homeDir?: string;
  maxCandidates?: number;
  concurrency?: number;
  useCache?: boolean;
  discover?: boolean;
  resume?: boolean;
  maxTimeMs?: number;
  useSurfaceCache?: boolean;
  onBeforeParseFile?: (relativePath: string) => void | Promise<void>;
  allowNetworkUpload?: boolean;
  saveManifest?: boolean;
  signal?: AbortSignal;
  onProgress?: ScanProgressCallback;
  logger?: Logger;
}

export interface AnalyzeProjectResult extends ScanProjectResult {
  aiExecuted: boolean;
}

function createOfflineGroundedMockProvider(model?: string): AIProvider {
  return new MockProvider({
    model: model ?? 'mock-deterministic-v1',
    responseFactory: (req) => {
      const metaMatch = req.userPrompt.match(
        /<untrusted_source_code label="verified_metadata_and_relationships">\s*([\s\S]*?)\s*<\/untrusted_source_code>/,
      );
      const parsedMeta = metaMatch?.[1]
        ? (JSON.parse(metaMatch[1]) as {
            verifiedMetadata?: {
              name?: string;
              suggestedToolName?: string;
              filePath?: string;
              startLine?: number;
              parameters?: Array<{ name: string; type?: string }>;
              returnType?: string;
            };
          })
        : {};

      if (req.jsonSchemaName === 'tool_spec_verification') {
        return {
          verified: true,
          warnings: [],
          notes: 'Verified tool specifications against static metadata.',
        };
      }

      if (req.jsonSchemaName === 'tool_description_generation') {
        const outer = metaMatch ? {} : (JSON.parse(req.userPrompt.match(/\{[\s\S]*\}/)?.[0] ?? '{}') as {
          suggestedToolName?: string;
          semanticAnalysis?: { purpose?: string };
          phase2Assessment?: { authRequired?: boolean; hasSideEffects?: boolean };
        });
        const toolName = (outer.suggestedToolName ?? 'generated_tool')
          .replace(/[^a-z0-9_]/g, '_')
          .toLowerCase();
        const purpose = outer.semanticAnalysis?.purpose ?? 'Executes the analyzed function.';
        const shortDesc = purpose.slice(0, 155).padEnd(12, '.');
        return {
          toolName: /^[a-z][a-z0-9_]{1,63}$/.test(toolName) ? toolName : `tool_${toolName.slice(0, 50)}`,
          shortDescription: shortDesc,
          detailedDescription: `${purpose} Grounded in static metadata and Phase 2 analysis.`,
          businessPurpose: purpose,
          whenToUse: `Use when you need to ${purpose.charAt(0).toLowerCase()}${purpose.slice(1)}`,
          sideEffects: outer.phase2Assessment?.hasSideEffects ? ['Observed side effects in Phase 2'] : [],
          authRequirements: outer.phase2Assessment?.authRequired ? 'Authentication required' : 'None observed',
          warnings: [],
          usageConstraints: ['Generated by deterministic offline mock provider'],
          confidence: 80,
          certainty: 'inferred',
          assumptions: ['Offline mock summary grounded in static metadata'],
        };
      }

      const vm = parsedMeta.verifiedMetadata;
      const fnName = vm?.name ?? 'function';
      const filePath = vm?.filePath ?? 'unknown.ts';
      const startLine = vm?.startLine ?? 1;
      const params = vm?.parameters ?? [];

      return {
        purpose: `Executes ${fnName} as defined in ${filePath}.`,
        problemSolved: `Provides ${fnName} capability.`,
        parameterMeanings: params.map((p) => ({
          name: p.name,
          meaning: `Parameter ${p.name}${p.type ? ` (${p.type})` : ''}`,
          certainty: p.type ? 'verified' : 'unknown',
        })),
        returnMeaning: {
          description: vm?.returnType ? `Returns ${vm.returnType}` : 'Return value',
          certainty: vm?.returnType ? 'verified' : 'unknown',
        },
        internalOperations: [`Executes ${fnName}`],
        dependenciesAndCalls: [],
        authRequirements: { required: false, detail: 'See Phase 2 assessment', certainty: 'inferred' },
        databaseInteractions: { present: false, detail: 'See Phase 2 assessment', certainty: 'inferred' },
        externalApiInteractions: { present: false, detail: 'See Phase 2 assessment', certainty: 'inferred' },
        sideEffects: [],
        errorHandling: { detail: 'Standard error propagation', certainty: 'unknown' },
        businessOperations: [],
        assumptions: ['Offline mock semantic analysis'],
        unknowns: [],
        evidenceRefs: [{ filePath, startLine, note: `Definition of ${fnName}` }],
        confidence: 80,
        warnings: [],
      };
    },
  });
}

export async function analyzeProject(
  options: AnalyzeProjectOptions,
): Promise<AnalyzeProjectResult> {
  const resolvedRoot = path.resolve(options.projectRoot);
  const loadedConfig = await loadConfig(resolvedRoot);
  const projectName = loadedConfig?.projectName ?? (await detectProjectName(resolvedRoot));
  const baseConfig = loadedConfig ?? createDefaultConfig(projectName);

  const scanResult = await scanProject({
    projectRoot: resolvedRoot,
    verbose: baseConfig.verbose,
    saveManifest: false,
    discover: options.discover,
    resume: options.resume,
    maxTimeMs: options.maxTimeMs,
    useSurfaceCache: options.useSurfaceCache,
    onBeforeParseFile: options.onBeforeParseFile,
    signal: options.signal,
    onProgress: options.onProgress,
    logger: options.logger,
  });

  if (!options.ai || options.discover) {
    let manifestPath: string | undefined;
    if (options.saveManifest !== false) {
      manifestPath = await writeManifest(
        resolvedRoot,
        scanResult.manifest,
        baseConfig.output.manifestPath,
      );
    }
    return {
      ...scanResult,
      manifestPath,
      aiExecuted: false,
    };
  }

  const existingProjectConfig = await loadConfig(resolvedRoot);
  const globalConfig = await loadGlobalConfig(options.homeDir);
  const effectiveAI = resolveEffectiveAIConfig({
    cli: {
      provider: options.provider,
      model: options.model,
      baseUrl: options.baseUrl,
      apiKeyEnvVar: options.apiKeyEnvVar,
      region: options.region,
      project: options.project,
      awsProfile: options.awsProfile,
    },
    projectConfig: existingProjectConfig,
    globalConfig,
  });

  const triageStage = resolveStageModelConfig('triage', effectiveAI);
  const generateStage = resolveStageModelConfig('generate', effectiveAI);
  const verifyStage = resolveStageModelConfig('verify', effectiveAI);

  const securityPolicy = SecurityPolicyConfigSchema.parse({
    allowNetworkUpload: Boolean(options.allowNetworkUpload),
    excludeCriticalRisk: true,
    maxCandidates: options.maxCandidates ?? 25,
  });

  assertProviderUploadAllowed(triageStage.provider, securityPolicy, triageStage.baseUrl);
  assertProviderUploadAllowed(generateStage.provider, securityPolicy, generateStage.baseUrl);
  assertProviderUploadAllowed(verifyStage.provider, securityPolicy, verifyStage.baseUrl);

  const buildStageProvider = (stageCfg: typeof triageStage): AIProvider => {
    if (stageCfg.provider === 'mock') {
      return createOfflineGroundedMockProvider(stageCfg.model);
    }
    const preset = getAIProviderPreset(stageCfg.provider);
    const keyRes = resolveApiKeyWithStore({
      provider: stageCfg.provider,
      envVarName: stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar,
      projectRoot: resolvedRoot,
    });
    const envWithKey =
      keyRes.apiKey && (stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar)
        ? { ...process.env, [stageCfg.apiKeyEnvVar ?? preset.apiKeyEnvVar!]: keyRes.apiKey }
        : process.env;
    validateProviderCredentials(stageCfg.provider, stageCfg.apiKeyEnvVar, envWithKey);
    return createAIProvider(toAIProviderConfig(stageCfg), { env: envWithKey });
  };

  const triageProvider = buildStageProvider(triageStage);
  const primaryGenerateProvider =
    triageStage.provider === generateStage.provider && triageStage.model === generateStage.model
      ? triageProvider
      : buildStageProvider(generateStage);
  const fallbackGenerateStage = effectiveAI.models?.fallback_generate
    ? resolveStageModelConfig('fallback_generate', effectiveAI)
    : undefined;
  const generateProvider: AIProvider = fallbackGenerateStage
    ? new FallbackAIProvider({
        primary: primaryGenerateProvider,
        resolveFallback: () => {
          assertProviderUploadAllowed(
            fallbackGenerateStage.provider,
            securityPolicy,
            fallbackGenerateStage.baseUrl,
          );
          return buildStageProvider(fallbackGenerateStage);
        },
        onFallback: (info) => {
          options.logger?.warn(
            `Primary generate provider "${info.primaryProvider}" (${info.primaryModel}) failed transiently (${info.reason}); falling back to "${fallbackGenerateStage.provider}" (${fallbackGenerateStage.model}).`,
          );
        },
      })
    : primaryGenerateProvider;
  const verifyProvider =
    verifyStage.provider === generateStage.provider && verifyStage.model === generateStage.model
      ? primaryGenerateProvider
      : buildStageProvider(verifyStage);
  const provider = primaryGenerateProvider;

  // Re-collect source files safely via ProjectScanner for bounded snippet extraction
  const scanner = new ProjectScanner(options.logger);
  const discovery = await scanner.discover({
    projectRoot: resolvedRoot,
    scanDirs: baseConfig.scanDirs,
    ignoredDirs: baseConfig.ignoredDirs,
    languages: baseConfig.languages,
    maxFileSizeBytes: baseConfig.maxFileSizeBytes,
    signal: options.signal,
    logger: options.logger,
  });
  const sourceFiles = new Map<string, string>(
    discovery.files.map((f) => [f.relativePath, f.content]),
  );

  const useCache = options.useCache !== false;
  const cachePath = path.join(resolvedRoot, CODEFORGE_DIR, 'ai-cache.json');
  const semanticCache = new AnalysisCache<SemanticFunctionAnalysis>();
  const descCache = new AnalysisCache<GeneratedToolDescription>();

  if (useCache) {
    await semanticCache.loadFromFile(cachePath);
  }

  const semanticReport = await analyzeSemantics({
    manifest: scanResult.manifest,
    sourceFiles,
    provider: triageProvider,
    cache: useCache ? semanticCache : undefined,
    concurrency: options.concurrency ?? 3,
    contextOptions: {
      maxCandidates: securityPolicy.maxCandidates,
      securityPolicy,
    },
    signal: options.signal,
  });

  if (useCache) {
    await semanticCache.saveToFile(cachePath);
  }

  const builtContexts = buildCodeContexts({
    manifest: scanResult.manifest,
    sourceFiles,
    options: {
      maxCandidates: securityPolicy.maxCandidates,
      securityPolicy,
    },
  });

  const ctxByFnId = new Map(builtContexts.contexts.map((c) => [c.verifiedMetadata.functionId, c]));
  const eligibleItems = semanticReport.analyses
    .map((sem) => ({
      context: ctxByFnId.get(sem.functionId),
      semanticAnalysis: sem,
    }))
    .filter(
      (item): item is { context: NonNullable<typeof item.context>; semanticAnalysis: SemanticFunctionAnalysis } =>
        Boolean(item.context && item.context.phase2Assessment.isSuitable),
    );

  const batchResult = await generateToolSpecsBatch(eligibleItems, {
    provider: generateProvider,
    securityPolicy,
    cache: useCache ? descCache : undefined,
    signal: options.signal,
  });

  if (batchResult.specs.length > 0) {
    await verifyProvider.completeStructured({
      systemPrompt:
        'Verify that the generated MCP tool names, descriptions, and risk classifications are consistent and grounded.',
      userPrompt: JSON.stringify(
        batchResult.specs.map((s) => ({
          toolName: s.description.toolName,
          shortDescription: s.description.shortDescription,
          riskLevel: s.description.preservedPhase2Assessment.riskLevel,
          suitable: s.description.preservedPhase2Assessment.isSuitable,
        })),
      ),
      jsonSchemaName: 'tool_spec_verification',
      jsonSchema: {
        type: 'object',
        properties: {
          verified: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } },
          notes: { type: 'string' },
        },
        required: ['verified', 'warnings'],
        additionalProperties: false,
      },
      temperature: 0,
      signal: options.signal,
    });
  }

  const aiAnalysis: AIAnalysisManifest = {
    version: '3.0',
    provider: provider.name,
    model: provider.model,
    generatedAt: new Date().toISOString(),
    tools: batchResult.specs.map((s) => ({
      functionId: s.description.functionId,
      candidateId: s.description.candidateId,
      toolName: s.description.toolName,
      shortDescription: s.description.shortDescription,
      detailedDescription: s.description.detailedDescription,
      businessPurpose: s.description.businessPurpose,
      whenToUse: s.description.whenToUse,
      sideEffects: s.description.sideEffects,
      authRequirements: s.description.authRequirements,
      warnings: [...new Set([...s.description.warnings, ...s.inputSchema.warnings, ...s.outputSchema.warnings])],
      usageConstraints: s.description.usageConstraints,
      confidence: s.description.confidence,
      certainty: s.description.certainty,
      assumptions: [...new Set([...s.description.assumptions, ...s.inputSchema.assumptions])],
      evidenceRefs: s.description.evidenceRefs,
      inputSchema: s.inputSchema.schema,
      outputSchema: s.outputSchema.schema,
      preservedRiskLevel: s.description.preservedPhase2Assessment.riskLevel,
      preservedSuitable: s.description.preservedPhase2Assessment.isSuitable,
    })),
    businessCapabilities: semanticReport.businessCapabilities.map((b) => ({
      category: b.category,
      functionIds: b.functionIds,
      verifiedCount: b.verifiedCount,
      inferredCount: b.inferredCount,
    })),
    failures: [
      ...semanticReport.failures.map((f) => ({ functionId: f.functionId, error: f.error })),
      ...batchResult.failures,
    ],
    stats: {
      analyzedCount: semanticReport.stats.analyzedCount,
      cachedCount: semanticReport.stats.cachedCount,
      failedCount: semanticReport.stats.failedCount + batchResult.failures.length,
      skippedCount: semanticReport.stats.skippedCount,
    },
  };

  const enrichedManifest: ProjectManifest = {
    ...scanResult.manifest,
    aiAnalysis,
  };

  let manifestPath: string | undefined;
  if (options.saveManifest !== false) {
    manifestPath = await writeManifest(
      resolvedRoot,
      enrichedManifest,
      baseConfig.output.manifestPath,
    );
  }

  return {
    manifest: enrichedManifest,
    manifestPath,
    warnings: scanResult.warnings,
    skippedFiles: scanResult.skippedFiles,
    aiExecuted: true,
  };
}

export interface GenerateMcpProjectOptions {
  projectRoot: string;
  outputDir: string;
  transport?: 'stdio';
  includeHighRisk?: boolean;
  ai?: boolean;
  smartNames?: boolean;
  provider?: AIProviderName;
  model?: string;
  baseUrl?: string;
  region?: string;
  project?: string;
  awsProfile?: string;
  homeDir?: string;
  allowNetworkUpload?: boolean;
  force?: boolean;
  selectedFunctionIds?: string[];
  directTargetPaths?: Record<string, string>;
  pythonTargetModules?: Record<string, string>;
  signal?: AbortSignal;
  onProgress?: ScanProgressCallback;
  logger?: Logger;
}

export interface GenerateMcpProjectResult {
  sourceRoot: string;
  outputDir: string;
  transport: 'stdio';
  languages: SupportedLanguage[];
  frameworks: string[];
  functionsAnalyzed: number;
  endpointsDetected: number;
  totalCandidates: number;
  approvedToolsCount: number;
  rejectedToolsCount: number;
  highRiskExcludedCount: number;
  unsupportedAdapterCount: number;
  registeredToolNames: string[];
  skippedTools: SkippedToolEmission[];
  writtenFiles: string[];
  warnings: string[];
}

function isDangerousOutputPath(outputDir: string, sourceRoot: string): string | null {
  const resolvedOut = path.resolve(outputDir);
  const resolvedSrc = path.resolve(sourceRoot);
  const parsed = path.parse(resolvedOut);

  if (resolvedOut === parsed.root) {
    return `Refusing to write to filesystem root "${resolvedOut}"`;
  }

  const lower = resolvedOut.toLowerCase();
  const dangerousPrefixes = [
    'c:\\windows',
    'c:\\program files',
    '/etc',
    '/usr',
    '/bin',
    '/sbin',
    '/var',
    '/system',
  ];
  if (
    dangerousPrefixes.some(
      (p) => lower === p || lower.startsWith(`${p}\\`) || lower.startsWith(`${p}/`),
    )
  ) {
    return `Refusing to write to system directory "${resolvedOut}"`;
  }

  if (resolvedOut === resolvedSrc || isPathInsideRoot(resolvedOut, resolvedSrc)) {
    return `Output directory "${resolvedOut}" must not overwrite or contain source project "${resolvedSrc}"`;
  }

  return null;
}

export async function generateMcpProject(
  options: GenerateMcpProjectOptions,
): Promise<GenerateMcpProjectResult> {
  const sourceRoot = path.resolve(options.projectRoot);
  const outputDir = path.resolve(options.outputDir);
  const transport = options.transport ?? 'stdio';

  if (transport !== 'stdio') {
    throw new ConfigError(`Unsupported transport "${String(transport)}". Only "stdio" is supported.`);
  }

  const pathDanger = isDangerousOutputPath(outputDir, sourceRoot);
  if (pathDanger) {
    throw new ConfigError(pathDanger);
  }

  let outputExists = false;
  try {
    const stat = await fs.lstat(outputDir);
    if (stat.isSymbolicLink()) {
      throw new ConfigError(`Output directory "${outputDir}" must not be a symlink.`);
    }
    outputExists = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (outputExists && !options.force) {
    throw new ConfigError(
      `Output directory already exists: ${outputDir}. Use --force to replace it.`,
    );
  }

  const analyzeResult = await analyzeProject({
    projectRoot: sourceRoot,
    ai: Boolean(options.ai),
    provider: options.provider,
    model: options.model,
    baseUrl: options.baseUrl,
    region: options.region,
    project: options.project,
    awsProfile: options.awsProfile,
    homeDir: options.homeDir,
    allowNetworkUpload: Boolean(options.allowNetworkUpload),
    saveManifest: false,
    signal: options.signal,
    onProgress: options.onProgress,
    logger: options.logger,
  });

  const manifest = analyzeResult.manifest;
  const blueprintResult = buildToolBlueprints(manifest, {
    allowHighRisk: Boolean(options.includeHighRisk),
    includeFunctionIds: options.selectedFunctionIds,
  });

  if (options.smartNames && blueprintResult.blueprints.length > 0) {
    const baseConfig = (await loadConfig(sourceRoot)) ?? createDefaultConfig(path.basename(sourceRoot));
    const globalConfig = await loadGlobalConfig(options.homeDir);
    const effectiveAI = resolveEffectiveAIConfig({
      cli: {
        provider: options.provider,
        model: options.model,
        baseUrl: options.baseUrl,
        region: options.region,
        project: options.project,
        awsProfile: options.awsProfile,
      },
      projectConfig: baseConfig,
      globalConfig,
    });
    const namingStage = resolveStageModelConfig('generate', effectiveAI);
    const securityPolicy = SecurityPolicyConfigSchema.parse({
      allowNetworkUpload: Boolean(options.allowNetworkUpload),
      excludeCriticalRisk: true,
    });
    assertProviderUploadAllowed(namingStage.provider, securityPolicy, namingStage.baseUrl);

    let namingProvider: AIProvider;
    if (namingStage.provider === 'mock') {
      namingProvider = createOfflineGroundedMockProvider(namingStage.model);
    } else {
      const preset = getAIProviderPreset(namingStage.provider);
      const keyRes = resolveApiKeyWithStore({
        provider: namingStage.provider,
        envVarName: namingStage.apiKeyEnvVar ?? preset.apiKeyEnvVar,
        projectRoot: sourceRoot,
      });
      const envWithKey =
        keyRes.apiKey && (namingStage.apiKeyEnvVar ?? preset.apiKeyEnvVar)
          ? { ...process.env, [namingStage.apiKeyEnvVar ?? preset.apiKeyEnvVar!]: keyRes.apiKey }
          : process.env;
      validateProviderCredentials(namingStage.provider, namingStage.apiKeyEnvVar, envWithKey);
      namingProvider = createAIProvider(toAIProviderConfig(namingStage), { env: envWithKey });
    }

    const scanner = new ProjectScanner(options.logger);
    const discovery = await scanner.discover({
      projectRoot: sourceRoot,
      scanDirs: baseConfig.scanDirs,
      ignoredDirs: baseConfig.ignoredDirs,
      languages: baseConfig.languages,
      maxFileSizeBytes: baseConfig.maxFileSizeBytes,
      signal: options.signal,
      logger: options.logger,
    });
    const sourceFiles = new Map<string, string>(
      discovery.files.map((f) => [f.relativePath, f.content]),
    );

    const smartRes = await applySmartNaming(
      blueprintResult.blueprints.map((bp) => ({
        functionId: bp.sourceFunctionId,
        toolName: bp.toolName,
        shortDescription: bp.shortDescription,
        sourceFilePath: bp.sourceFilePath,
        endpointMethod: bp.endpoint?.method,
        endpointPath: bp.endpoint?.path,
        handlerName: bp.endpoint?.handlerName,
      })),
      {
        provider: namingProvider,
        projectRoot: sourceRoot,
        sourceFiles,
        baseUrl: namingStage.baseUrl,
        securityPolicy,
        signal: options.signal,
      },
    );

    const byFnId = new Map(smartRes.results.map((r) => [r.functionId, r]));
    for (const bp of blueprintResult.blueprints) {
      const updated = byFnId.get(bp.sourceFunctionId);
      if (updated && !updated.usedFallback) {
        bp.toolName = updated.toolName;
        bp.shortDescription = updated.shortDescription;
        bp.detailedDescription = updated.shortDescription;
      }
    }
    blueprintResult.warnings.push(...smartRes.warnings);
  }

  const generatedProject = emitTypeScriptMcpProject(blueprintResult, {
    allowHighRisk: Boolean(options.includeHighRisk),
    directTargetPaths: options.directTargetPaths,
    pythonTargetModules: options.pythonTargetModules,
  });

  const validation = validateGeneratedMcpProject(generatedProject);
  if (!validation.valid) {
    throw new ConfigError(
      `Generated MCP project failed validation: ${validation.errors.join('; ')}`,
    );
  }

  // Stage in temporary sibling directory so failures never leave partial output
  const stagingDir = `${outputDir}.codeforge-staging-${Date.now()}`;
  let writtenFiles: string[] = [];
  try {
    await writeGeneratedMcpProject(stagingDir, generatedProject);
    if (outputExists && options.force) {
      await fs.rm(outputDir, { recursive: true, force: true });
    }
    await fs.mkdir(path.dirname(outputDir), { recursive: true });
    await fs.rename(stagingDir, outputDir);
    writtenFiles = generatedProject.files.map((f) => path.join(outputDir, f.path));
  } catch (err) {
    await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }

  const highRiskExcludedCount = (manifest.intelligence?.toolCandidates ?? []).filter(
    (c) => c.riskLevel === 'high' && !options.includeHighRisk,
  ).length;
  const unsupportedAdapterCount = generatedProject.skippedTools.filter((s) =>
    s.reason.includes('not supported') || s.reason.includes('No explicit'),
  ).length;

  return {
    sourceRoot,
    outputDir,
    transport,
    languages: manifest.project.languages,
    frameworks: manifest.project.frameworks.map((f) => f.name),
    functionsAnalyzed: manifest.statistics.functionsFound,
    endpointsDetected: manifest.statistics.endpointsFound,
    totalCandidates: manifest.intelligence?.toolCandidates.length ?? 0,
    approvedToolsCount: blueprintResult.approvedCount + blueprintResult.highRiskApprovedCount,
    rejectedToolsCount: blueprintResult.rejectedCount,
    highRiskExcludedCount,
    unsupportedAdapterCount,
    registeredToolNames: generatedProject.registeredTools.map((t) => t.toolName),
    skippedTools: generatedProject.skippedTools,
    writtenFiles,
    warnings: [...analyzeResult.warnings, ...generatedProject.warnings],
  };
}
