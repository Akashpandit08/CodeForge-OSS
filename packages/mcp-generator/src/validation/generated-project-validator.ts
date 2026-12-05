import { promises as fs } from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import { ToolNameSchema } from '@codeforge/ai-engine';
import type { GeneratedMcpProject } from '../emitters/emitter-types.js';

const REQUIRED_FILES = [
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
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

export interface GeneratedProjectValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateGeneratedMcpProject(
  project: GeneratedMcpProject,
): GeneratedProjectValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fileMap = new Map(project.files.map((f) => [f.path, f.content]));

  // 1. Required files
  for (const reqFile of REQUIRED_FILES) {
    if (!fileMap.has(reqFile)) {
      errors.push(`Missing required generated file: ${reqFile}`);
    }
  }

  // 1b. Python bridge files required when python_subprocess tools are registered
  const hasPythonTools = project.registeredTools.some(
    (t) => t.adapterType === 'python_subprocess',
  );
  if (hasPythonTools) {
    for (const pyFile of ['src/adapters/python-bridge-adapter.ts', 'python/codeforge_bridge.py']) {
      if (!fileMap.has(pyFile)) {
        errors.push(`Missing required Python bridge file: ${pyFile}`);
      }
    }
  }

  // 2. Unique & valid tool names + approval/security checks + Ajv Draft 2020-12 compilation
  const seenNames = new Set<string>();
  const ajv = new Ajv2020({ allErrors: true, strict: false });

  for (const tool of project.registeredTools) {
    const nameCheck = ToolNameSchema.safeParse(tool.toolName);
    if (!nameCheck.success) {
      errors.push(`Invalid generated tool name "${tool.toolName}"`);
    }
    if (seenNames.has(tool.toolName)) {
      errors.push(`Duplicate generated tool name "${tool.toolName}"`);
    }
    seenNames.add(tool.toolName);

    if (tool.approvalStatus === 'rejected' || !tool.suitable) {
      errors.push(`Rejected or unsuitable tool "${tool.toolName}" must not be registered`);
    }
    if (tool.riskLevel === 'critical' || tool.riskLevel === 'unknown') {
      errors.push(`Tool "${tool.toolName}" with risk "${tool.riskLevel}" must not be registered`);
    }

    if (tool.adapterType === 'http' && (!tool.endpoint?.path || !tool.endpoint?.method)) {
      errors.push(`HTTP tool "${tool.toolName}" is missing verified endpoint metadata`);
    }
    if (
      tool.adapterType !== 'http' &&
      tool.adapterType !== 'direct_typescript' &&
      tool.adapterType !== 'python_subprocess'
    ) {
      errors.push(`Tool "${tool.toolName}" has unsupported adapterType "${tool.adapterType}"`);
    }

    try {
      ajv.compile(tool.inputSchema);
    } catch (err) {
      errors.push(
        `Input JSON Schema for "${tool.toolName}" failed Draft 2020-12 compilation: ${(err as Error).message}`,
      );
    }
  }

  // 3. Check relative imports in generated TS files & secret/eval safety
  for (const file of project.files) {
    for (const pattern of SECRET_LEAK_PATTERNS) {
      if (pattern.test(file.content)) {
        errors.push(`Potential secret pattern detected in generated file "${file.path}"`);
      }
    }

    if (file.path.endsWith('.ts')) {
      if (/\beval\s*\(|new\s+Function\s*\(/.test(file.content)) {
        errors.push(`Unsafe dynamic code execution detected in generated file "${file.path}"`);
      }

      const dir = path.posix.dirname(file.path);
      const importMatches = file.content.matchAll(/from\s+['"](\.[^'"]+)['"]/g);
      for (const match of importMatches) {
        const relImport = match[1]!;
        const resolvedTs = path.posix
          .join(dir, relImport)
          .replace(/\.js$/, '.ts');
        if (!fileMap.has(resolvedTs)) {
          errors.push(`Unresolved relative import "${relImport}" in "${file.path}"`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export async function writeGeneratedMcpProject(
  outputDir: string,
  project: GeneratedMcpProject,
): Promise<string[]> {
  const validation = validateGeneratedMcpProject(project);
  if (!validation.valid) {
    throw new Error(`Generated MCP project failed validation: ${validation.errors.join('; ')}`);
  }

  const writtenPaths: string[] = [];
  for (const file of project.files) {
    const targetPath = path.join(outputDir, file.path);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, file.content, 'utf8');
    writtenPaths.push(targetPath);
  }
  return writtenPaths;
}
