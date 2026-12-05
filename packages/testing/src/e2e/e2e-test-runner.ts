import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { ToolBlueprint } from '@codeforge/mcp-generator';
import { redactSensitiveTestText } from '../test-context.js';
import type { E2EGeneratedProjectValidation } from './e2e-test-types.js';

const REQUIRED_GENERATED_FILES = [
  'package.json',
  'tsconfig.json',
  'src/server.ts',
  'src/tools.ts',
  'src/adapters/http-adapter.ts',
  'src/adapters/direct-typescript-adapter.ts',
  'src/security/input-validator.ts',
  'src/security/output-sanitizer.ts',
  'src/security/runtime-middleware.ts',
  '.env.example',
  'README.md',
] as const;

const SECRET_LEAK_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bsk-ant-[A-Za-z0-9_-]{12,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

async function collectRelativeFiles(
  rootDir: string,
  currentDir = rootDir,
): Promise<string[]> {
  const entries = await fs.readdir(currentDir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (
      entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === 'dist' ||
      entry.name === '.codeforge'
    ) {
      continue;
    }
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectRelativeFiles(rootDir, fullPath)));
    } else if (entry.isFile()) {
      files.push(path.relative(rootDir, fullPath).replace(/\\/g, '/'));
    }
  }

  return files.sort((a, b) => a.localeCompare(b));
}

export async function snapshotSourceTreeHashes(
  rootDir: string,
): Promise<Map<string, string>> {
  const relFiles = await collectRelativeFiles(rootDir);
  const hashes = new Map<string, string>();

  for (const rel of relFiles) {
    const content = await fs.readFile(path.join(rootDir, rel));
    const digest = createHash('sha256').update(content).digest('hex');
    hashes.set(rel, digest);
  }

  return hashes;
}

export function compareTreeHashes(
  before: Map<string, string>,
  after: Map<string, string>,
): string[] {
  const diffs: string[] = [];
  for (const [file, digest] of before.entries()) {
    const afterDigest = after.get(file);
    if (afterDigest !== digest) {
      diffs.push(`Source file modified or deleted: ${file}`);
    }
  }
  for (const file of after.keys()) {
    if (!before.has(file)) {
      diffs.push(`Unexpected file created in source project: ${file}`);
    }
  }
  return diffs;
}

export function extractRegisteredToolNamesFromToolsTs(toolsTsContent: string): string[] {
  const names = new Set<string>();
  const matches = toolsTsContent.matchAll(
    /server\.registerTool\(\s*['"]([a-z0-9_]+)['"]/g,
  );
  for (const m of matches) {
    if (m[1]) names.add(m[1]);
  }
  const altMatches = toolsTsContent.matchAll(/toolName:\s*['"]([a-z0-9_]+)['"]/g);
  for (const m of altMatches) {
    if (m[1]) names.add(m[1]);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

export async function validateGeneratedProjectDirectory(
  generatedDir: string,
  expectedBlueprints?: ToolBlueprint[],
): Promise<E2EGeneratedProjectValidation> {
  const errors: string[] = [];
  const warnings: string[] = [];

  let stat;
  try {
    stat = await fs.lstat(generatedDir);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      checkedFiles: [],
      errors: [`Generated project directory does not exist: ${redactSensitiveTestText(msg)}`],
      warnings,
      registeredToolNames: [],
    };
  }

  if (!stat.isDirectory()) {
    return {
      valid: false,
      checkedFiles: [],
      errors: [`Generated project path is not a directory: ${generatedDir}`],
      warnings,
      registeredToolNames: [],
    };
  }

  const relFiles = await collectRelativeFiles(generatedDir);
  const fileSet = new Set(relFiles);

  for (const reqFile of REQUIRED_GENERATED_FILES) {
    if (!fileSet.has(reqFile)) {
      errors.push(`Missing required generated file: ${reqFile}`);
    }
  }

  // Validate package.json metadata
  if (fileSet.has('package.json')) {
    try {
      const pkgRaw = await fs.readFile(path.join(generatedDir, 'package.json'), 'utf8');
      const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
      if (typeof pkg.name !== 'string' || !pkg.name) {
        errors.push('Generated package.json is missing a valid "name" field');
      }
      if (!pkg.dependencies || typeof pkg.dependencies !== 'object') {
        errors.push('Generated package.json is missing "dependencies"');
      }
    } catch {
      errors.push('Generated package.json is not valid JSON');
    }
  }

  // Validate .env.example contains placeholders only
  if (fileSet.has('.env.example')) {
    const envExample = await fs.readFile(path.join(generatedDir, '.env.example'), 'utf8');
    for (const pattern of SECRET_LEAK_PATTERNS) {
      if (pattern.test(envExample)) {
        errors.push('Real secret pattern detected in .env.example');
      }
    }
  }

  // Scan all text files for secrets, eval, and unresolved relative imports
  for (const rel of relFiles) {
    if (!rel.endsWith('.ts') && !rel.endsWith('.py') && !rel.endsWith('.json') && !rel.endsWith('.md')) {
      continue;
    }
    const content = await fs.readFile(path.join(generatedDir, rel), 'utf8');
    for (const pattern of SECRET_LEAK_PATTERNS) {
      if (pattern.test(content)) {
        errors.push(`Potential secret pattern detected in generated file "${rel}"`);
      }
    }

    if (rel.endsWith('.ts')) {
      if (/\beval\s*\(|new\s+Function\s*\(/.test(content)) {
        errors.push(`Unsafe dynamic code execution detected in generated file "${rel}"`);
      }

      const dir = path.posix.dirname(rel);
      const importMatches = content.matchAll(/from\s+['"](\.[^'"]+)['"]/g);
      for (const match of importMatches) {
        const relImport = match[1]!;
        const resolvedTs = path.posix.join(dir, relImport).replace(/\.js$/, '.ts');
        if (!fileSet.has(resolvedTs)) {
          errors.push(`Unresolved relative import "${relImport}" in "${rel}"`);
        }
      }
    }
  }

  let registeredToolNames: string[] = [];
  if (fileSet.has('src/tools.ts')) {
    const toolsContent = await fs.readFile(path.join(generatedDir, 'src/tools.ts'), 'utf8');
    registeredToolNames = extractRegisteredToolNamesFromToolsTs(toolsContent);

    if (
      toolsContent.includes('./adapters/python-bridge-adapter.js') ||
      toolsContent.includes('PythonBridgeAdapter')
    ) {
      for (const pyFile of ['src/adapters/python-bridge-adapter.ts', 'python/codeforge_bridge.py']) {
        if (!fileSet.has(pyFile)) {
          errors.push(`Missing required Python bridge file: ${pyFile}`);
        }
      }
    }
  }

  if (expectedBlueprints) {
    const registeredSet = new Set(registeredToolNames);
    for (const bp of expectedBlueprints) {
      const shouldBeRejected =
        bp.approvalStatus === 'rejected' ||
        !bp.suitable ||
        bp.riskLevel === 'critical' ||
        bp.riskLevel === 'unknown' ||
        bp.adapterType === 'unsupported';

      if (shouldBeRejected && registeredSet.has(bp.toolName)) {
        errors.push(
          `Rejected/critical/unsupported tool "${bp.toolName}" was registered in generated server`,
        );
      }
    }
  }

  return {
    valid: errors.length === 0,
    checkedFiles: relFiles,
    errors,
    warnings,
    registeredToolNames,
  };
}
