import type { SupportedLanguage } from '@codeforge/shared';
import type { EvidenceCertainty, EvidenceReference, SemanticFunctionAnalysis } from '../analysis/semantic-types.js';
import type { FunctionCodeContext } from '../context/code-context.js';
import { AIProviderError } from '../providers/provider.interface.js';
import {
  JSON_SCHEMA_DIALECT,
  JsonSchemaNodeSchema,
  type JsonSchemaNode,
  type JsonSchemaPrimitiveType,
  type SchemaFieldEvidence,
  type SuggestedJsonSchema,
} from './generation-types.js';

function makeNullableNode(node: JsonSchemaNode): JsonSchemaNode {
  if (!node.type) {
    return node;
  }
  const types: JsonSchemaPrimitiveType[] = Array.isArray(node.type) ? [...node.type] : [node.type];
  if (!types.includes('null')) {
    types.push('null');
  }
  return { ...node, type: types };
}

export interface SchemaSuggestionOptions {
  maxSchemaDepth?: number;
  includeRejectedDiagnostic?: boolean;
}

interface MappedTypeResult {
  node: JsonSchemaNode;
  certainty: EvidenceCertainty;
  rationale: string;
  assumptions: string[];
  warnings: string[];
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let depthAngle = 0;
  let quote: string | null = null;
  let current = '';

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      current += ch;
      if (ch === quote && text[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') depthParen += 1;
    else if (ch === ')') depthParen -= 1;
    else if (ch === '[') depthBracket += 1;
    else if (ch === ']') depthBracket -= 1;
    else if (ch === '{') depthBrace += 1;
    else if (ch === '}') depthBrace -= 1;
    else if (ch === '<') depthAngle += 1;
    else if (ch === '>') depthAngle -= 1;

    if (
      ch === delimiter &&
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0 &&
      depthAngle === 0
    ) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  if (current.trim().length > 0) {
    parts.push(current.trim());
  }
  return parts;
}

export function mapSourceTypeToJsonSchema(
  rawType: string | undefined,
  language: SupportedLanguage,
  depth = 1,
  maxDepth = 5,
): MappedTypeResult {
  if (!rawType || rawType.trim().length === 0) {
    return {
      node: { description: 'Type could not be determined statically (unannotated)' },
      certainty: 'unknown',
      rationale: 'No static type annotation present in source code',
      assumptions: [],
      warnings: ['Missing type annotation; omitted JSON Schema type constraint'],
    };
  }

  if (depth > maxDepth) {
    throw new AIProviderError({
      message: `Schema depth exceeded maximum allowed depth (${maxDepth})`,
      provider: 'mock',
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
    });
  }

  const t = rawType.trim();

  // Unwrap Promise<T>
  if (language === 'typescript' && /^Promise<(.+)>$/i.test(t)) {
    const inner = t.replace(/^Promise<(.+)>$/i, '$1').trim();
    return mapSourceTypeToJsonSchema(inner, language, depth, maxDepth);
  }

  // Handle Python Optional[T]
  if (language === 'python' && /^Optional\[(.+)\]$/i.test(t)) {
    const inner = t.replace(/^Optional\[(.+)\]$/i, '$1').trim();
    const mapped = mapSourceTypeToJsonSchema(inner, language, depth, maxDepth);
    return {
      ...mapped,
      node: makeNullableNode(mapped.node),
      rationale: `${mapped.rationale}; nullable via Optional[...]`,
    };
  }

  // Handle union types: T | null, T | undefined, T | None, or string literal enums 'a' | 'b'
  const unionParts = splitTopLevel(t, '|');
  if (unionParts.length > 1) {
    const nonNullParts = unionParts.filter(
      (p) => !['null', 'undefined', 'None'].includes(p.trim()),
    );
    const isNullable = nonNullParts.length < unionParts.length;

    const allStringLiterals =
      nonNullParts.length > 0 &&
      nonNullParts.every(
        (p) => (p.startsWith("'") && p.endsWith("'")) || (p.startsWith('"') && p.endsWith('"')),
      );

    if (allStringLiterals) {
      const enumBase: JsonSchemaNode = {
        type: 'string',
        enum: nonNullParts.map((p) => p.slice(1, -1)),
      };
      return {
        node: isNullable ? makeNullableNode(enumBase) : enumBase,
        certainty: 'verified',
        rationale: `String literal enum union (${rawType})`,
        assumptions: [],
        warnings: [],
      };
    }

    if (nonNullParts.length === 1) {
      const inner = mapSourceTypeToJsonSchema(nonNullParts[0], language, depth, maxDepth);
      return {
        ...inner,
        node: isNullable ? makeNullableNode(inner.node) : inner.node,
        rationale: `${inner.rationale}${isNullable ? ' (nullable)' : ''}`,
      };
    }
  }

  // Handle Python Literal['a', 'b']
  if (language === 'python' && /^Literal\[(.+)\]$/i.test(t)) {
    const inner = t.replace(/^Literal\[(.+)\]$/i, '$1');
    const items = splitTopLevel(inner, ',').map((s) => s.replace(/^['"]|['"]$/g, ''));
    return {
      node: { type: 'string', enum: items },
      certainty: 'verified',
      rationale: `Python Literal enum (${rawType})`,
      assumptions: [],
      warnings: [],
    };
  }

  // Array types: T[], Array<T>, list[T], List[T]
  if (t.endsWith('[]')) {
    const inner = mapSourceTypeToJsonSchema(t.slice(0, -2), language, depth + 1, maxDepth);
    return {
      node: { type: 'array', items: inner.node },
      certainty: inner.certainty,
      rationale: `Array of ${t.slice(0, -2)}`,
      assumptions: inner.assumptions,
      warnings: inner.warnings,
    };
  }
  const genericArrayMatch = t.match(/^(?:Array<(.+)>|(?:list|List)\[(.+)\])$/);
  if (genericArrayMatch) {
    const innerType = genericArrayMatch[1] ?? genericArrayMatch[2];
    const inner = mapSourceTypeToJsonSchema(innerType, language, depth + 1, maxDepth);
    return {
      node: { type: 'array', items: inner.node },
      certainty: inner.certainty,
      rationale: `Typed array (${rawType})`,
      assumptions: inner.assumptions,
      warnings: inner.warnings,
    };
  }

  // Inline TypeScript object literal type: { a: string; b?: number }
  if (t.startsWith('{') && t.endsWith('}')) {
    const body = t.slice(1, -1).trim();
    const fields = splitTopLevel(body, ';').flatMap((part) => splitTopLevel(part, ','));
    const properties: Record<string, JsonSchemaNode> = {};
    const required: string[] = [];
    const assumptions: string[] = [];
    const warnings: string[] = [];
    let overallCertainty: EvidenceCertainty = 'verified';

    for (const field of fields) {
      const colonIdx = field.indexOf(':');
      if (colonIdx === -1) continue;
      const rawKey = field.slice(0, colonIdx).trim();
      const optional = rawKey.endsWith('?');
      const key = rawKey.replace(/\?$/, '').trim();
      const fieldType = field.slice(colonIdx + 1).trim();
      const mapped = mapSourceTypeToJsonSchema(fieldType, language, depth + 1, maxDepth);
      properties[key] = mapped.node;
      if (!optional) required.push(key);
      if (mapped.certainty === 'unknown') overallCertainty = 'inferred';
      assumptions.push(...mapped.assumptions);
      warnings.push(...mapped.warnings);
    }

    return {
      node: {
        type: 'object',
        properties,
        required,
        additionalProperties: false,
      },
      certainty: overallCertainty,
      rationale: `Inline object type (${rawType})`,
      assumptions,
      warnings,
    };
  }

  // Primitives
  const lower = t.toLowerCase();
  if (lower === 'string' || lower === 'str') {
    return {
      node: { type: 'string' },
      certainty: 'verified',
      rationale: `Primitive ${t}`,
      assumptions: [],
      warnings: [],
    };
  }
  if (lower === 'int') {
    return {
      node: { type: 'integer' },
      certainty: 'verified',
      rationale: `Python integer (${t})`,
      assumptions: [],
      warnings: [],
    };
  }
  if (lower === 'number' || lower === 'float') {
    return {
      node: { type: 'number' },
      certainty: 'verified',
      rationale: `Numeric type (${t})`,
      assumptions: [],
      warnings: [],
    };
  }
  if (lower === 'boolean' || lower === 'bool') {
    return {
      node: { type: 'boolean' },
      certainty: 'verified',
      rationale: `Boolean type (${t})`,
      assumptions: [],
      warnings: [],
    };
  }
  if (lower === 'void' || lower === 'none' || lower === 'null') {
    return {
      node: { type: 'null' },
      certainty: 'verified',
      rationale: `Void/null return (${t})`,
      assumptions: [],
      warnings: [],
    };
  }
  if (lower === 'unknown' || lower === 'any' || lower === 'object') {
    return {
      node:
        lower === 'object'
          ? { type: 'object' }
          : { description: `Unconstrained type (${t})` },
      certainty: lower === 'object' ? 'inferred' : 'unknown',
      rationale: `Unconstrained type (${t})`,
      assumptions: [],
      warnings: lower === 'any' || lower === 'unknown' ? [`Broad type "${t}" lacks field structure`] : [],
    };
  }

  if (/^(?:Record<|dict\[|Dict\[)/i.test(t)) {
    return {
      node: { type: 'object', additionalProperties: true },
      certainty: 'verified',
      rationale: `Dictionary/Record type (${t})`,
      assumptions: [],
      warnings: [],
    };
  }

  // Named custom DTO / class / interface
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
    return {
      node: { type: 'object', additionalProperties: false },
      certainty: 'inferred',
      rationale: `Named type reference "${t}" mapped as structured object`,
      assumptions: [`Exact properties of "${t}" require resolving its type definition`],
      warnings: [`Nested fields of "${t}" are not expanded without type resolution`],
    };
  }

  return {
    node: { description: `Complex unmapped type (${t})` },
    certainty: 'unknown',
    rationale: `Complex type "${t}" could not be deterministically mapped`,
    assumptions: [],
    warnings: [`Unmapped complex type "${t}"`],
  };
}

export function measureSchemaDepth(node: JsonSchemaNode, current = 1): number {
  let max = current;
  if (node.properties) {
    for (const prop of Object.values(node.properties)) {
      max = Math.max(max, measureSchemaDepth(prop, current + 1));
    }
  }
  if (node.items) {
    max = Math.max(max, measureSchemaDepth(node.items, current + 1));
  }
  return max;
}

export function validateJsonSchemaNode(
  node: unknown,
  maxDepth = 5,
): JsonSchemaNode {
  const parsed = JsonSchemaNodeSchema.safeParse(node);
  if (!parsed.success) {
    throw new AIProviderError({
      message: `Invalid JSON Schema structure: ${parsed.error.issues[0]?.message ?? 'schema error'}`,
      provider: 'mock',
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
      cause: parsed.error,
    });
  }

  const depth = measureSchemaDepth(parsed.data);
  if (depth > maxDepth) {
    throw new AIProviderError({
      message: `JSON Schema depth ${depth} exceeds maximum allowed depth (${maxDepth})`,
      provider: 'mock',
      errorCode: 'INVALID_RESPONSE',
      retryable: false,
    });
  }

  const checkRequired = (n: JsonSchemaNode): void => {
    if (n.required) {
      const propKeys = new Set(Object.keys(n.properties ?? {}));
      for (const reqKey of n.required) {
        if (!propKeys.has(reqKey)) {
          throw new AIProviderError({
            message: `Invalid JSON Schema: required property "${reqKey}" is not defined in properties`,
            provider: 'mock',
            errorCode: 'INVALID_RESPONSE',
            retryable: false,
          });
        }
      }
    }
    if (n.properties) {
      for (const child of Object.values(n.properties)) {
        checkRequired(child);
      }
    }
    if (n.items) {
      checkRequired(n.items);
    }
  };

  checkRequired(parsed.data);
  return parsed.data;
}

export function suggestSchemasForFunction(
  context: FunctionCodeContext,
  semanticAnalysis?: SemanticFunctionAnalysis,
  options: SchemaSuggestionOptions = {},
): { inputSchema: SuggestedJsonSchema; outputSchema: SuggestedJsonSchema } {
  const maxDepth = options.maxSchemaDepth ?? 5;
  const { verifiedMetadata, phase2Assessment } = context;

  if (phase2Assessment.riskLevel === 'critical' && !options.includeRejectedDiagnostic) {
    throw new AIProviderError({
      message: `Refusing schema generation for critical-risk function "${verifiedMetadata.name}"`,
      provider: 'mock',
      errorCode: 'INVALID_REQUEST',
      retryable: false,
    });
  }

  const fnRef: EvidenceReference = {
    filePath: verifiedMetadata.filePath,
    startLine: verifiedMetadata.startLine,
    endLine: verifiedMetadata.endLine,
    note: `Signature of ${verifiedMetadata.name}`,
  };

  const paramMeanings = new Map(
    (semanticAnalysis?.analysis.parameterMeanings ?? []).map((p) => [p.name, p.meaning]),
  );

  const properties: Record<string, JsonSchemaNode> = {};
  const required: string[] = [];
  const fieldEvidence: SchemaFieldEvidence[] = [];
  const warnings: string[] = [];
  const assumptions: string[] = [];

  const usedParamKeys = new Set<string>();
  for (let i = 0; i < verifiedMetadata.parameters.length; i++) {
    const param = verifiedMetadata.parameters[i]!;
    const trimmedName = param.name.trim();
    let propKey = trimmedName;
    if (trimmedName.startsWith('{')) {
      propKey = 'params';
    } else if (trimmedName.startsWith('[')) {
      propKey = 'items';
    } else if (trimmedName.length > 64 || /[\s\r\n{}]/.test(trimmedName)) {
      propKey =
        trimmedName
          .replace(/[^a-zA-Z0-9_]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 48) || `arg${i + 1}`;
    }
    let uniqueKey = propKey;
    let suffix = 2;
    while (usedParamKeys.has(uniqueKey)) {
      uniqueKey = `${propKey}_${suffix++}`;
    }
    usedParamKeys.add(uniqueKey);

    const mapped = mapSourceTypeToJsonSchema(param.type, verifiedMetadata.language, 2, maxDepth);
    const rawDescription = paramMeanings.get(param.name);
    const description = rawDescription ? rawDescription.slice(0, 500) : undefined;
    properties[uniqueKey] = {
      ...mapped.node,
      ...(description ? { description } : {}),
    };
    if (!param.optional) {
      required.push(uniqueKey);
    }
    fieldEvidence.push({
      fieldPath: uniqueKey,
      sourceType: param.type,
      certainty: mapped.certainty,
      rationale: mapped.rationale,
      evidenceRefs: [fnRef],
    });
    warnings.push(...mapped.warnings);
    assumptions.push(...mapped.assumptions);
  }

  const rawInputNode: JsonSchemaNode = {
    $schema: JSON_SCHEMA_DIALECT,
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
  const validatedInput = validateJsonSchemaNode(rawInputNode, maxDepth);
  const inputDepth = measureSchemaDepth(validatedInput);

  const hasUnknownParam = fieldEvidence.some((f) => f.certainty === 'unknown');
  const hasInferredParam = fieldEvidence.some((f) => f.certainty === 'inferred');
  const inputCertainty: EvidenceCertainty =
    verifiedMetadata.parameters.length === 0
      ? 'verified'
      : hasUnknownParam
        ? 'unknown'
        : hasInferredParam
          ? 'inferred'
          : 'verified';

  const inputConfidence =
    inputCertainty === 'verified' ? 95 : inputCertainty === 'inferred' ? 75 : 45;

  const mappedOutput = mapSourceTypeToJsonSchema(
    verifiedMetadata.returnType,
    verifiedMetadata.language,
    1,
    maxDepth,
  );
  const outputDescription = semanticAnalysis?.analysis.returnMeaning.description;
  const validatedOutput = validateJsonSchemaNode(
    {
      $schema: JSON_SCHEMA_DIALECT,
      ...mappedOutput.node,
      ...(outputDescription ? { description: outputDescription.slice(0, 500) } : {}),
    },
    maxDepth,
  );

  const outputConfidence =
    mappedOutput.certainty === 'verified' ? 95 : mappedOutput.certainty === 'inferred' ? 75 : 45;

  return {
    inputSchema: {
      schema: validatedInput,
      fieldEvidence,
      depth: inputDepth,
      confidence: inputConfidence,
      certainty: inputCertainty,
      warnings: [...new Set(warnings)],
      assumptions: [...new Set(assumptions)],
      evidenceRefs: [fnRef],
    },
    outputSchema: {
      schema: validatedOutput,
      fieldEvidence: [
        {
          fieldPath: '$return',
          sourceType: verifiedMetadata.returnType,
          certainty: mappedOutput.certainty,
          rationale: mappedOutput.rationale,
          evidenceRefs: [fnRef],
        },
      ],
      depth: measureSchemaDepth(validatedOutput),
      confidence: outputConfidence,
      certainty: mappedOutput.certainty,
      warnings: [...new Set(mappedOutput.warnings)],
      assumptions: [...new Set(mappedOutput.assumptions)],
      evidenceRefs: [fnRef],
    },
  };
}
