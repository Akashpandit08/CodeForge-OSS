import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isPathInsideRoot } from '@codeforge/shared';
import { z } from 'zod';
import { redactSecret, type AIProvider } from '../providers/provider.interface.js';
import { frameUntrustedPrompt, sanitizeUntrustedText } from '../security/prompt-sanitizer.js';
import {
  SecurityPolicyConfigSchema,
  assertProviderUploadAllowed,
  type SecurityPolicyConfig,
} from '../security/security-policy.js';

const MAX_DOCS_CONTEXT_CHARS = 6_000;
const MAX_HANDLER_SNIPPET_CHARS = 3_000;

const SmartNameResponseSchema = z.object({
  toolName: z.string().min(2).max(64),
  shortDescription: z.string().min(4).max(200),
});

const SMART_NAME_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['toolName', 'shortDescription'],
  properties: {
    toolName: { type: 'string' },
    shortDescription: { type: 'string' },
  },
};

export interface SmartNameCandidateInput {
  functionId: string;
  toolName: string;
  shortDescription: string;
  sourceFilePath: string;
  endpointMethod?: string;
  endpointPath?: string;
  handlerName?: string;
}

export interface SmartNamedCandidateResult {
  functionId: string;
  toolName: string;
  shortDescription: string;
  usedFallback: boolean;
}

export interface SmartNamingResult {
  results: SmartNamedCandidateResult[];
  warnings: string[];
}

export interface SmartNamingOptions {
  provider: AIProvider;
  projectRoot: string;
  sourceFiles?: ReadonlyMap<string, string>;
  baseUrl?: string;
  securityPolicy?: SecurityPolicyConfig;
  signal?: AbortSignal;
}

export function normalizeToolName(raw: string): string | null {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(normalized)) {
    return null;
  }
  return normalized;
}

export async function collectDocsContext(
  projectRoot: string,
  maxChars: number = MAX_DOCS_CONTEXT_CHARS,
): Promise<string> {
  let resolvedRoot: string;
  try {
    resolvedRoot = await fs.realpath(path.resolve(projectRoot));
  } catch {
    return '';
  }

  const chunks: string[] = [];
  let remaining = maxChars;

  const tryReadSafe = async (relPath: string): Promise<void> => {
    if (remaining <= 0) return;
    const candidate = path.resolve(resolvedRoot, relPath);
    try {
      const real = await fs.realpath(candidate);
      if (!isPathInsideRoot(resolvedRoot, real)) return;
      const content = await fs.readFile(real, 'utf8');
      const cleaned = redactSecret(content).slice(0, remaining);
      if (cleaned.trim()) {
        chunks.push(`### ${relPath}\n${cleaned}`);
        remaining -= cleaned.length;
      }
    } catch {
      // Missing or unreadable doc file is non-fatal
    }
  };

  await tryReadSafe('README.md');

  const docsDir = path.join(resolvedRoot, 'docs');
  try {
    const realDocs = await fs.realpath(docsDir);
    if (isPathInsideRoot(resolvedRoot, realDocs)) {
      const entries = await fs.readdir(realDocs, { withFileTypes: true });
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (remaining <= 0) break;
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
          await tryReadSafe(path.posix.join('docs', entry.name));
        }
      }
    }
  } catch {
    // docs/ directory is optional
  }

  return chunks.join('\n\n');
}

export async function applySmartNaming(
  candidates: SmartNameCandidateInput[],
  options: SmartNamingOptions,
): Promise<SmartNamingResult> {
  const policy = SecurityPolicyConfigSchema.parse(options.securityPolicy ?? {});
  assertProviderUploadAllowed(options.provider.name, policy, options.baseUrl);

  const docsContext = await collectDocsContext(options.projectRoot, MAX_DOCS_CONTEXT_CHARS);
  const warnings: string[] = [];
  const usedNames = new Set<string>();
  const results: SmartNamedCandidateResult[] = [];

  for (const candidate of candidates) {
    if (options.signal?.aborted) {
      results.push({
        functionId: candidate.functionId,
        toolName: candidate.toolName,
        shortDescription: candidate.shortDescription,
        usedFallback: true,
      });
      continue;
    }

    const rawSource = options.sourceFiles?.get(candidate.sourceFilePath) ?? '';
    const sanitizedSnippet = rawSource
      ? sanitizeUntrustedText(redactSecret(rawSource), {
          maxSnippetChars: MAX_HANDLER_SNIPPET_CHARS,
        }).sanitizedText
      : '';

    const systemPrompt = [
      'You are an API-to-MCP tool naming assistant.',
      'Generate a concise, action-oriented snake_case toolName and a shortDescription (1 sentence) grounded strictly in the provided endpoint/handler metadata and documentation.',
      'Never invent capabilities, side effects, or endpoints not present in the input.',
      ...(docsContext ? [`\nProject Documentation Context:\n${docsContext}`] : []),
    ].join('\n');

    const untrustedPayload = JSON.stringify({
      currentToolName: candidate.toolName,
      currentDescription: candidate.shortDescription,
      method: candidate.endpointMethod,
      path: candidate.endpointPath,
      handlerName: candidate.handlerName,
      sourceFilePath: candidate.sourceFilePath,
      handlerSnippet: sanitizedSnippet,
    });

    const framed = frameUntrustedPrompt(systemPrompt, [
      { label: 'endpoint_and_handler', content: untrustedPayload },
    ]);

    try {
      const response = await options.provider.completeStructured({
        systemPrompt: framed.systemPrompt,
        userPrompt: framed.userPrompt,
        jsonSchemaName: 'smart_tool_name',
        jsonSchema: SMART_NAME_JSON_SCHEMA,
        maxTokens: 256,
        temperature: 0,
        enablePromptCaching: true,
        signal: options.signal,
      });

      const parsed = SmartNameResponseSchema.safeParse(response.parsedJson);
      const validName = parsed.success ? normalizeToolName(parsed.data.toolName) : null;

      if (!parsed.success || !validName || usedNames.has(validName)) {
        usedNames.add(candidate.toolName);
        warnings.push(
          `Smart naming returned invalid or duplicate name for "${candidate.toolName}"; keeping deterministic fallback.`,
        );
        results.push({
          functionId: candidate.functionId,
          toolName: candidate.toolName,
          shortDescription: candidate.shortDescription,
          usedFallback: true,
        });
        continue;
      }

      usedNames.add(validName);
      results.push({
        functionId: candidate.functionId,
        toolName: validName,
        shortDescription: redactSecret(parsed.data.shortDescription.trim()),
        usedFallback: false,
      });
    } catch (err) {
      usedNames.add(candidate.toolName);
      warnings.push(
        `Smart naming failed for "${candidate.toolName}" (${redactSecret(
          err instanceof Error ? err.message : String(err),
        )}); keeping deterministic fallback.`,
      );
      results.push({
        functionId: candidate.functionId,
        toolName: candidate.toolName,
        shortDescription: candidate.shortDescription,
        usedFallback: true,
      });
    }
  }

  return { results, warnings };
}
