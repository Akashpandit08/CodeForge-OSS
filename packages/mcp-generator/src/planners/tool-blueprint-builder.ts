import { CodeForgeError, createStableId, type EndpointInfo, type FunctionInfo } from '@codeforge/shared';
import type { ProjectManifest } from '@codeforge/manifest';
import type { ToolCandidateAnalysis } from '@codeforge/intelligence';
import {
  JSON_SCHEMA_DIALECT,
  JsonSchemaNodeSchema,
  ToolNameSchema,
  buildCodeContexts,
  suggestSchemasForFunction,
  type JsonSchemaNode,
} from '@codeforge/ai-engine';
import { evaluateToolApproval } from '../policy/tool-approval-gate.js';
import { selectAdapterForFunction } from './adapter-selector.js';
import {
  BLUEPRINT_VERSION,
  BlueprintBuilderOptionsSchema,
  ToolBlueprintSchema,
  type BlueprintBuilderOptions,
  type ToolBlueprint,
  type ToolBlueprintBuildResult,
} from '../types.js';

function normalizeToolName(rawName: string): string {
  const snake = rawName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

  const prefixed = /^[a-z]/.test(snake) ? snake : `tool_${snake}`;
  return prefixed.slice(0, 64);
}

function buildFallbackDescriptions(fn: FunctionInfo): {
  shortDescription: string;
  detailedDescription: string;
} {
  const doc = fn.documentation?.trim();
  if (doc && doc.length >= 10) {
    const firstSentence = doc.split(/\r?\n/)[0]!.trim();
    const short =
      firstSentence.length >= 10
        ? firstSentence.slice(0, 160)
        : `Executes ${fn.name} (${firstSentence})`.slice(0, 160);
    const detailed = doc.length >= 10 ? doc.slice(0, 2000) : short;
    return { shortDescription: short, detailedDescription: detailed };
  }

  const base = `Executes ${fn.name} defined in ${fn.filePath}.`;
  return {
    shortDescription: base.slice(0, 160),
    detailedDescription: `${base} (${fn.parameters.length} parameter(s)).`.slice(0, 2000),
  };
}

function normalizeParamKey(rawName: string, index: number, used: Set<string>): string {
  const trimmed = rawName.trim();
  let candidate = trimmed;
  if (trimmed.startsWith('{')) {
    candidate = 'params';
  } else if (trimmed.startsWith('[')) {
    candidate = 'items';
  } else if (trimmed.length > 64 || /[\s\r\n{}]/.test(trimmed)) {
    candidate = trimmed.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || `arg${index + 1}`;
  }
  let unique = candidate;
  let suffix = 2;
  while (used.has(unique)) {
    unique = `${candidate}_${suffix++}`;
  }
  used.add(unique);
  return unique;
}

function buildFallbackInputSchema(fn: FunctionInfo): JsonSchemaNode {
  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];
  const usedKeys = new Set<string>();
  for (let i = 0; i < fn.parameters.length; i++) {
    const param = fn.parameters[i]!;
    const key = normalizeParamKey(param.name, i, usedKeys);
    const label = param.name.trim().startsWith('{')
      ? 'Destructured object parameter'
      : param.name.trim().startsWith('[')
        ? 'Destructured array parameter'
        : `Parameter ${param.name.trim()}`;
    properties[key] = { description: label.slice(0, 500) };
    if (!param.optional) {
      required.push(key);
    }
  }
  return {
    $schema: JSON_SCHEMA_DIALECT,
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

export function buildToolBlueprints(
  manifest: ProjectManifest,
  options: BlueprintBuilderOptions = {},
): ToolBlueprintBuildResult {
  const resolved = BlueprintBuilderOptionsSchema.parse(options);
  const warnings: string[] = [];

  const fnById = new Map<string, FunctionInfo>(manifest.functions.map((f) => [f.id, f]));
  const candidateByFnId = new Map<string, ToolCandidateAnalysis>(
    (manifest.intelligence?.toolCandidates ?? []).map((c) => [c.functionId, c]),
  );

  // Map functionId -> EndpointInfo via apiMappings or handlerName+filePath fallback
  const endpointById = new Map<string, EndpointInfo>(manifest.endpoints.map((e) => [e.id, e]));
  const endpointByFnId = new Map<string, EndpointInfo>();
  for (const mapping of manifest.intelligence?.apiMappings ?? []) {
    if (mapping.handlerFunctionId) {
      const ep = endpointById.get(mapping.endpointId);
      if (ep) endpointByFnId.set(mapping.handlerFunctionId, ep);
    }
  }
  for (const ep of manifest.endpoints) {
    const matchedFn = manifest.functions.find(
      (f) =>
        f.filePath === ep.filePath &&
        f.name === ep.handlerName &&
        (ep.controllerName === undefined || f.className === ep.controllerName),
    );
    if (matchedFn && !endpointByFnId.has(matchedFn.id)) {
      endpointByFnId.set(matchedFn.id, ep);
    }
  }

  const aiToolByFnId = new Map(
    (manifest.aiAnalysis?.tools ?? []).map((t) => [t.functionId, t]),
  );

  // Build Phase 3 contexts for deterministic fallback schema suggestions when aiAnalysis is absent
  const contextByFnId = new Map(
    manifest.intelligence
      ? buildCodeContexts({
          manifest,
          options: {
            maxCandidates: 500,
            securityPolicy: {
              excludeCriticalRisk: false,
              excludeUnsuitable: false,
              maxCandidates: 500,
            },
          },
        }).contexts.map((c) => [c.verifiedMetadata.functionId, c])
      : [],
  );

  const blueprints: ToolBlueprint[] = [];
  const seenApprovedToolNames = new Set<string>();
  let rejectedCount = 0;
  let approvedCount = 0;
  let highRiskApprovedCount = 0;

  // Iterate deterministically over functions
  const sortedFunctions = [...manifest.functions].sort(
    (a, b) => a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine,
  );

  const includeSet = resolved.includeFunctionIds
    ? new Set(resolved.includeFunctionIds)
    : undefined;

  for (const fn of sortedFunctions) {
    if (fn.name === 'constructor' || fn.name === '__init__') continue;
    if (includeSet && !includeSet.has(fn.id)) continue;

    const phase2Candidate = candidateByFnId.get(fn.id);
    const aiTool = aiToolByFnId.get(fn.id);
    const endpoint = endpointByFnId.get(fn.id);

    const approval = evaluateToolApproval({
      phase2Candidate,
      allowHighRisk: resolved.allowHighRisk,
    });

    if (approval.approvalStatus === 'rejected') {
      rejectedCount += 1;
      if (!resolved.includeRejected) {
        continue;
      }
    }

    const adapterSelection = selectAdapterForFunction({
      fn,
      endpoint,
      framework: endpoint?.framework,
    });

    const rawToolName = aiTool?.toolName ?? phase2Candidate?.suggestedToolName ?? fn.name;
    const toolName = ToolNameSchema.parse(normalizeToolName(rawToolName));

    if (approval.approvalStatus !== 'rejected') {
      if (seenApprovedToolNames.has(toolName)) {
        throw new CodeForgeError(
          `Duplicate MCP tool name "${toolName}" detected for function "${fn.name}" (${fn.filePath})`,
          'DUPLICATE_TOOL_NAME',
        );
      }
      seenApprovedToolNames.add(toolName);
    }

    let inputSchema: JsonSchemaNode;
    let outputSchema: JsonSchemaNode | undefined;
    let schemaWarnings: string[] = [];

    if (aiTool) {
      inputSchema = JsonSchemaNodeSchema.parse(aiTool.inputSchema);
      outputSchema = aiTool.outputSchema
        ? JsonSchemaNodeSchema.parse(aiTool.outputSchema)
        : undefined;
    } else {
      const ctx = contextByFnId.get(fn.id);
      if (ctx) {
        const suggested = suggestSchemasForFunction(ctx, undefined, {
          maxSchemaDepth: resolved.maxSchemaDepth,
          includeRejectedDiagnostic: true,
        });
        inputSchema = suggested.inputSchema.schema;
        outputSchema = suggested.outputSchema.schema;
        schemaWarnings = [...suggested.inputSchema.warnings, ...suggested.outputSchema.warnings];
      } else {
        inputSchema = buildFallbackInputSchema(fn);
      }
    }

    const fallbackDesc = buildFallbackDescriptions(fn);
    const shortDescription = aiTool?.shortDescription ?? fallbackDesc.shortDescription;
    const detailedDescription = aiTool?.detailedDescription ?? fallbackDesc.detailedDescription;

    const blueprint: ToolBlueprint = ToolBlueprintSchema.parse({
      toolId: createStableId('bp', fn.id),
      toolName,
      shortDescription,
      detailedDescription,
      inputSchema,
      outputSchema,
      sourceFunctionId: fn.id,
      sourceFilePath: fn.filePath,
      sourceLanguage: fn.language,
      framework: adapterSelection.framework,
      adapterType: adapterSelection.adapterType,
      adapterReason: adapterSelection.reason,
      endpoint: adapterSelection.endpoint,
      authRequired: phase2Candidate?.authRequired ?? false,
      riskLevel: approval.riskLevel,
      suitable: approval.suitable,
      sideEffects: aiTool?.sideEffects ?? (phase2Candidate?.hasSideEffects ? ['Observed side effects'] : []),
      evidenceRefs:
        aiTool?.evidenceRefs ?? [
          {
            filePath: fn.filePath,
            startLine: fn.startLine,
            endLine: fn.endLine,
            note: `Static declaration of ${fn.name}`,
          },
        ],
      confidence: aiTool?.confidence ?? (phase2Candidate ? Math.round(phase2Candidate.confidence * 100) : 30),
      warnings: [
        ...new Set([
          ...approval.warnings,
          ...adapterSelection.warnings,
          ...schemaWarnings,
          ...(aiTool?.warnings ?? []),
        ]),
      ],
      approvalStatus: approval.approvalStatus,
      approvalReasons: approval.reasons,
      usedAiAnalysis: Boolean(aiTool),
    });

    if (approval.approvalStatus === 'approved') approvedCount += 1;
    else if (approval.approvalStatus === 'approved_high_risk') highRiskApprovedCount += 1;

    blueprints.push(blueprint);
  }

  // Silence unused fnById lint if not needed further
  void fnById;

  blueprints.sort((a, b) => a.toolName.localeCompare(b.toolName) || a.toolId.localeCompare(b.toolId));

  return {
    version: BLUEPRINT_VERSION,
    projectName: manifest.project.name,
    blueprints,
    rejectedCount,
    approvedCount,
    highRiskApprovedCount,
    warnings,
  };
}
