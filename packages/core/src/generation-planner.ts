import { ConfigError } from '@codeforge/shared';
import type { ProjectManifest } from '@codeforge/manifest';
import { buildToolBlueprints, type ToolBlueprint } from '@codeforge/mcp-generator';

export type GenerationSelectionMode =
  | 'default'
  | 'auto'
  | 'endpoints'
  | 'all-endpoints'
  | 'custom';

export interface GenerationCandidatePreview {
  functionId: string;
  toolName: string;
  shortDescription: string;
  sourceFilePath: string;
  endpointLabel?: string;
  endpointMethod?: string;
  endpointPath?: string;
  handlerName?: string;
  riskLevel: ToolBlueprint['riskLevel'];
  approvalStatus: ToolBlueprint['approvalStatus'];
  approvalReasons: string[];
  confidence: number;
  matchScore: number;
}

export interface GenerationPlanOptions {
  mode: GenerationSelectionMode;
  includeHighRisk?: boolean;
  endpointSelectors?: string[];
  query?: string;
}

export interface GenerationPlanResult {
  mode: GenerationSelectionMode;
  selected: GenerationCandidatePreview[];
  rejectedMatches: GenerationCandidatePreview[];
  allEligibleCount: number;
  allEndpointCount: number;
  warnings: string[];
}

const QUERY_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'as',
  'by',
  'can',
  'create',
  'expose',
  'for',
  'from',
  'get',
  'in',
  'into',
  'is',
  'manage',
  'mcp',
  'of',
  'on',
  'or',
  'server',
  'that',
  'the',
  'their',
  'to',
  'tool',
  'tools',
  'use',
  'with',
]);

function toPreview(bp: ToolBlueprint, matchScore = 0): GenerationCandidatePreview {
  return {
    functionId: bp.sourceFunctionId,
    toolName: bp.toolName,
    shortDescription: bp.shortDescription,
    sourceFilePath: bp.sourceFilePath,
    endpointLabel: bp.endpoint ? `${bp.endpoint.method} ${bp.endpoint.path}` : undefined,
    endpointMethod: bp.endpoint?.method,
    endpointPath: bp.endpoint?.path,
    handlerName: bp.endpoint?.handlerName,
    riskLevel: bp.riskLevel,
    approvalStatus: bp.approvalStatus,
    approvalReasons: bp.approvalReasons,
    confidence: bp.confidence,
    matchScore,
  };
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !QUERY_STOP_WORDS.has(t));
}

function scoreCandidateForQuery(bp: ToolBlueprint, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const haystack = [
    bp.toolName,
    bp.shortDescription,
    bp.detailedDescription,
    bp.sourceFilePath,
    bp.endpoint?.method ?? '',
    bp.endpoint?.path ?? '',
    bp.endpoint?.handlerName ?? '',
    bp.endpoint?.controllerName ?? '',
    ...(bp.endpoint?.parameters ?? []),
  ]
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const token of tokens) {
    const singular = token.endsWith('s') && token.length > 3 ? token.slice(0, -1) : token;
    if (haystack.includes(token) || haystack.includes(singular)) {
      score += bp.toolName.includes(singular) || bp.endpoint?.path.toLowerCase().includes(singular) ? 3 : 1;
    }
  }
  return score;
}

function matchesEndpointSelector(bp: ToolBlueprint, selector: string): boolean {
  if (!bp.endpoint) return false;
  const norm = selector.trim().toLowerCase();
  if (!norm) return false;
  const fullLabel = `${bp.endpoint.method} ${bp.endpoint.path}`.toLowerCase();
  return (
    fullLabel === norm ||
    bp.endpoint.path.toLowerCase() === norm ||
    bp.endpoint.handlerName.toLowerCase() === norm ||
    bp.toolName.toLowerCase() === norm
  );
}

export function planGenerationFromManifest(
  manifest: ProjectManifest,
  options: GenerationPlanOptions,
): GenerationPlanResult {
  const buildRes = buildToolBlueprints(manifest, {
    allowHighRisk: Boolean(options.includeHighRisk),
    includeRejected: true,
  });

  const eligible = buildRes.blueprints.filter((bp) => bp.approvalStatus !== 'rejected');
  const rejected = buildRes.blueprints.filter((bp) => bp.approvalStatus === 'rejected');
  const eligibleEndpoints = eligible.filter((bp) => Boolean(bp.endpoint));

  if (options.mode === 'default') {
    return {
      mode: 'default',
      selected: eligible.map((bp) => toPreview(bp)),
      rejectedMatches: [],
      allEligibleCount: eligible.length,
      allEndpointCount: eligibleEndpoints.length,
      warnings: buildRes.warnings,
    };
  }

  if (options.mode === 'auto') {
    if (eligible.length === 0) {
      throw new ConfigError(
        'No eligible functions or endpoints were discovered for automatic MCP generation.',
      );
    }
    const ranked = [...eligible]
      .sort((a, b) => {
        const scoreA = (a.endpoint ? 20 : 0) + a.confidence;
        const scoreB = (b.endpoint ? 20 : 0) + b.confidence;
        return scoreB - scoreA || a.toolName.localeCompare(b.toolName);
      })
      .map((bp) => toPreview(bp, (bp.endpoint ? 20 : 0) + bp.confidence));

    return {
      mode: 'auto',
      selected: ranked,
      rejectedMatches: [],
      allEligibleCount: eligible.length,
      allEndpointCount: eligibleEndpoints.length,
      warnings: buildRes.warnings,
    };
  }

  if (options.mode === 'all-endpoints') {
    if (eligibleEndpoints.length === 0) {
      throw new ConfigError(
        'No eligible HTTP endpoints were discovered in this project. Use default or --auto mode for non-HTTP functions.',
      );
    }
    return {
      mode: 'all-endpoints',
      selected: eligibleEndpoints.map((bp) => toPreview(bp)),
      rejectedMatches: [],
      allEligibleCount: eligible.length,
      allEndpointCount: eligibleEndpoints.length,
      warnings: buildRes.warnings,
    };
  }

  if (options.mode === 'endpoints') {
    const selectors = (options.endpointSelectors ?? [])
      .map((s) => s.trim())
      .filter(Boolean);
    if (selectors.length === 0) {
      throw new ConfigError('No endpoint identifiers provided for --endpoints.');
    }

    const selectedMap = new Map<string, GenerationCandidatePreview>();
    const invalidSelectors: string[] = [];
    const blockedSelectors: string[] = [];

    for (const sel of selectors) {
      const matchedEligible = eligibleEndpoints.filter((bp) => matchesEndpointSelector(bp, sel));
      if (matchedEligible.length > 0) {
        for (const bp of matchedEligible) {
          selectedMap.set(bp.sourceFunctionId, toPreview(bp));
        }
        continue;
      }

      const matchedRejected = rejected.filter((bp) => matchesEndpointSelector(bp, sel));
      if (matchedRejected.length > 0) {
        blockedSelectors.push(sel);
      } else {
        invalidSelectors.push(sel);
      }
    }

    if (blockedSelectors.length > 0) {
      throw new ConfigError(
        `Selected endpoint(s) blocked by risk/approval policy: ${blockedSelectors.join(', ')}. Use --include-high-risk if appropriate.`,
      );
    }

    if (invalidSelectors.length > 0) {
      const available = eligibleEndpoints
        .map((bp) => `${bp.endpoint!.method} ${bp.endpoint!.path} (${bp.toolName})`)
        .join(', ');
      throw new ConfigError(
        `Invalid endpoint identifier(s): ${invalidSelectors.join(', ')}. Available eligible endpoints: ${
          available || 'none'
        }.`,
      );
    }

    return {
      mode: 'endpoints',
      selected: [...selectedMap.values()],
      rejectedMatches: [],
      allEligibleCount: eligible.length,
      allEndpointCount: eligibleEndpoints.length,
      warnings: buildRes.warnings,
    };
  }

  // Custom natural-language query mode
  const query = options.query?.trim() ?? '';
  if (!query) {
    throw new ConfigError('--custom mode requires a non-empty --query "<description>".');
  }

  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    throw new ConfigError(
      `Query "${query}" did not contain specific capability keywords. Describe the domain, endpoint, or function you want to expose.`,
    );
  }

  const matchedEligible = eligible
    .map((bp) => ({ bp, score: scoreCandidateForQuery(bp, tokens) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || b.bp.confidence - a.bp.confidence)
    .map((item) => toPreview(item.bp, item.score));

  const matchedRejected = rejected
    .map((bp) => ({ bp, score: scoreCandidateForQuery(bp, tokens) }))
    .filter((item) => item.score > 0)
    .map((item) => toPreview(item.bp, item.score));

  if (matchedEligible.length === 0) {
    if (matchedRejected.length > 0) {
      throw new ConfigError(
        `Matching capability for "${query}" was found (${matchedRejected
          .map((r) => r.toolName)
          .join(', ')}) but blocked by security/approval gates (${matchedRejected[0]?.approvalReasons.join(
          '; ',
        )}).`,
      );
    }
    throw new ConfigError(
      `No discovered functions or endpoints matched query "${query}". Discovered ${eligible.length} eligible tool(s): ${
        eligible.map((b) => b.toolName).slice(0, 10).join(', ') || 'none'
      }.`,
    );
  }

  return {
    mode: 'custom',
    selected: matchedEligible,
    rejectedMatches: matchedRejected,
    allEligibleCount: eligible.length,
    allEndpointCount: eligibleEndpoints.length,
    warnings: buildRes.warnings,
  };
}
