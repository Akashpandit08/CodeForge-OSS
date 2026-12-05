import type { DetectedFramework, FrameworkId, SupportedLanguage } from '@codeforge/shared';
import type { FrameworkDetectionContext, FrameworkDetector } from './types.js';

function getPackageJsonDeps(context: FrameworkDetectionContext): Set<string> {
  const deps = new Set<string>();
  for (const cfg of context.configFiles) {
    if (cfg.name.toLowerCase() !== 'package.json') continue;
    try {
      const parsed = JSON.parse(cfg.content) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        peerDependencies?: Record<string, string>;
      };
      for (const group of [parsed.dependencies, parsed.devDependencies, parsed.peerDependencies]) {
        if (!group) continue;
        for (const name of Object.keys(group)) {
          deps.add(name.toLowerCase());
        }
      }
    } catch {
      // Ignore malformed package.json during framework detection
    }
  }
  return deps;
}

function getPythonManifestText(context: FrameworkDetectionContext): string {
  return context.configFiles
    .filter((c) => {
      const lower = c.name.toLowerCase();
      return lower === 'requirements.txt' || lower === 'pyproject.toml' || lower === 'pipfile';
    })
    .map((c) => c.content.toLowerCase())
    .join('\n');
}

function hasPythonDep(manifestText: string, pkgName: string): boolean {
  const regex = new RegExp(`(^|[^a-z0-9_-])${pkgName}([^a-z0-9_-]|$)`, 'm');
  return regex.test(manifestText);
}

interface SignalRule {
  id: FrameworkId;
  name: string;
  language: SupportedLanguage;
  npmDeps?: string[];
  pythonDeps?: string[];
  importPrefixes: string[];
  decoratorMarkers?: string[];
}

const FRAMEWORK_RULES: SignalRule[] = [
  {
    id: 'nestjs',
    name: 'NestJS',
    language: 'typescript',
    npmDeps: ['@nestjs/core', '@nestjs/common'],
    importPrefixes: ['@nestjs/'],
    decoratorMarkers: ['@Controller', '@Injectable', '@Module'],
  },
  {
    id: 'express',
    name: 'Express',
    language: 'typescript',
    npmDeps: ['express'],
    importPrefixes: ['express'],
  },
  {
    id: 'fastify',
    name: 'Fastify',
    language: 'typescript',
    npmDeps: ['fastify'],
    importPrefixes: ['fastify'],
  },
  {
    id: 'fastapi',
    name: 'FastAPI',
    language: 'python',
    pythonDeps: ['fastapi'],
    importPrefixes: ['fastapi'],
  },
  {
    id: 'flask',
    name: 'Flask',
    language: 'python',
    pythonDeps: ['flask'],
    importPrefixes: ['flask'],
  },
  {
    id: 'django',
    name: 'Django',
    language: 'python',
    pythonDeps: ['django'],
    importPrefixes: ['django'],
  },
];

function createRuleDetector(rule: SignalRule): FrameworkDetector {
  return {
    id: rule.id,
    name: rule.name,
    language: rule.language,
    detect(context: FrameworkDetectionContext): DetectedFramework | null {
      let confidence = 0;
      const evidence: string[] = [];

      if (rule.npmDeps) {
        const npmDeps = getPackageJsonDeps(context);
        const matched = rule.npmDeps.filter((d) => npmDeps.has(d));
        if (matched.length > 0) {
          confidence += 0.45;
          evidence.push(`Found dependency in package.json: ${matched.join(', ')}`);
        }
      }

      if (rule.pythonDeps) {
        const pyManifest = getPythonManifestText(context);
        const matched = rule.pythonDeps.filter((d) => hasPythonDep(pyManifest, d));
        if (matched.length > 0) {
          confidence += 0.45;
          evidence.push(`Found dependency in Python manifest: ${matched.join(', ')}`);
        }
      }

      const matchingImports = new Set<string>();
      const matchingDecorators = new Set<string>();
      let endpointCount = 0;

      for (const result of context.parsedResults) {
        if (result.file.language !== rule.language) continue;

        for (const imp of result.imports) {
          if (rule.importPrefixes.some((prefix) => imp.source.startsWith(prefix))) {
            matchingImports.add(imp.source);
          }
        }

        if (rule.decoratorMarkers) {
          for (const cls of result.classes) {
            for (const dec of cls.decorators) {
              if (rule.decoratorMarkers.some((marker) => dec.startsWith(marker))) {
                matchingDecorators.add(dec);
              }
            }
          }
        }

        for (const ep of result.endpoints) {
          if (ep.framework === rule.id) {
            endpointCount += 1;
          }
        }
      }

      if (matchingImports.size > 0) {
        confidence += 0.35;
        evidence.push(`Found imports: ${[...matchingImports].slice(0, 5).join(', ')}`);
      }

      if (matchingDecorators.size > 0) {
        confidence += 0.2;
        evidence.push(`Found decorators: ${[...matchingDecorators].slice(0, 5).join(', ')}`);
      }

      if (endpointCount > 0) {
        confidence += 0.2;
        evidence.push(`Detected ${endpointCount} ${rule.name} route endpoint(s)`);
      }

      const finalConfidence = Math.min(1, Number(confidence.toFixed(2)));
      if (finalConfidence <= 0 || evidence.length === 0) {
        return null;
      }

      return {
        id: rule.id,
        name: rule.name,
        language: rule.language,
        confidence: finalConfidence,
        evidence,
      };
    },
  };
}

export class FrameworkDetectorRegistry {
  private readonly detectors: FrameworkDetector[] = [];

  constructor(initialDetectors?: FrameworkDetector[]) {
    const defaults = initialDetectors ?? FRAMEWORK_RULES.map(createRuleDetector);
    this.detectors.push(...defaults);
  }

  register(detector: FrameworkDetector): void {
    this.detectors.push(detector);
  }

  detectAll(
    context: FrameworkDetectionContext,
    minConfidence = 0.4,
  ): DetectedFramework[] {
    const detected: DetectedFramework[] = [];
    for (const detector of this.detectors) {
      const result = detector.detect(context);
      if (result && result.confidence >= minConfidence) {
        detected.push(result);
      }
    }
    return detected.sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id));
  }
}
