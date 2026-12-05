import type {
  JsonSchemaLike,
  SchemaTargetInput,
  SchemaTestCaseSpec,
} from './schema-test-types.js';

interface SynthResult {
  supported: boolean;
  value?: unknown;
  reason?: string;
}

function getPrimaryType(schema: JsonSchemaLike): { primary?: string; nullable: boolean } {
  if (Array.isArray(schema.type)) {
    const nullable = schema.type.includes('null');
    const primary = schema.type.find((t) => t !== 'null') ?? (nullable ? 'null' : undefined);
    return { primary, nullable };
  }
  return { primary: schema.type, nullable: schema.type === 'null' };
}

export function synthesizeValidValue(schema: JsonSchemaLike, depth = 0): SynthResult {
  if (depth > 6) {
    return { supported: false, reason: 'Schema depth exceeds deterministic synthesis limit' };
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return { supported: true, value: schema.enum[0] };
  }

  const { primary } = getPrimaryType(schema);
  if (!primary) {
    return {
      supported: false,
      reason: 'Missing explicit type constraint; refusing to guess business-specific value',
    };
  }

  switch (primary) {
    case 'string': {
      if (schema.format === 'email') return { supported: true, value: 'user@example.com' };
      if (schema.format === 'uuid') {
        return { supported: true, value: '123e4567-e89b-12d3-a456-426614174000' };
      }
      if (schema.format === 'uri') return { supported: true, value: 'https://example.com' };
      if (schema.format === 'date-time') {
        return { supported: true, value: '2026-01-01T00:00:00Z' };
      }
      const minLen = schema.minLength ?? 1;
      const maxLen = schema.maxLength ?? Math.max(minLen, 8);
      const targetLen = Math.min(maxLen, Math.max(minLen, 4));
      return { supported: true, value: 'a'.repeat(Math.max(0, targetLen)) };
    }
    case 'integer': {
      const min = schema.minimum ?? 1;
      const max = schema.maximum ?? Math.max(min, 10);
      const val = Math.ceil(min);
      return { supported: true, value: Math.min(max, val) };
    }
    case 'number': {
      const min = schema.minimum ?? 1;
      const max = schema.maximum ?? Math.max(min, 10);
      return { supported: true, value: Math.min(max, min) };
    }
    case 'boolean':
      return { supported: true, value: true };
    case 'null':
      return { supported: true, value: null };
    case 'array': {
      const minItems = schema.minItems ?? 1;
      if (minItems === 0) return { supported: true, value: [] };
      if (!schema.items) {
        return { supported: false, reason: 'Array schema missing items definition' };
      }
      const itemSynth = synthesizeValidValue(schema.items, depth + 1);
      if (!itemSynth.supported) return itemSynth;
      return {
        supported: true,
        value: Array.from({ length: minItems }, () => structuredClone(itemSynth.value)),
      };
    }
    case 'object': {
      const obj: Record<string, unknown> = {};
      const reqKeys = schema.required ?? [];
      for (const key of reqKeys) {
        const propSchema = schema.properties?.[key];
        if (!propSchema) {
          return { supported: false, reason: `Required property "${key}" has no schema definition` };
        }
        const propSynth = synthesizeValidValue(propSchema, depth + 1);
        if (!propSynth.supported) {
          return {
            supported: false,
            reason: `Property "${key}": ${propSynth.reason}`,
          };
        }
        obj[key] = propSynth.value;
      }
      return { supported: true, value: obj };
    }
    default:
      return { supported: false, reason: `Unsupported JSON Schema type "${primary}"` };
  }
}

function mismatchedValueForType(primaryType: string): unknown {
  if (primaryType === 'string') return 12345;
  if (primaryType === 'number' || primaryType === 'integer') return 'not-a-number';
  if (primaryType === 'boolean') return 'not-a-boolean';
  if (primaryType === 'array') return { not: 'an-array' };
  if (primaryType === 'object') return 'not-an-object';
  return 12345;
}

export function buildValidationCasesForSchema(
  target: SchemaTargetInput,
  schema: JsonSchemaLike,
  targetKind: 'input' | 'output',
): SchemaTestCaseSpec[] {
  const category = targetKind === 'input' ? 'input_validation' : 'output_validation';
  const prefix = `${target.toolId}__${targetKind}`;
  const cases: SchemaTestCaseSpec[] = [];

  // 1. Schema compilation check
  cases.push({
    id: `${prefix}__compile`,
    name: `${target.toolName} (${targetKind}): Draft 2020-12 schema compiles`,
    category: 'schema',
    severity: 'high',
    toolId: target.toolId,
    targetKind,
    expectation: 'compile',
    reason: `Verify ${targetKind} JSON Schema compiles cleanly under Ajv Draft 2020-12`,
    evidenceRefs: target.evidenceRefs,
  });

  // 2. Valid representative fixture
  const validSynth = synthesizeValidValue(schema);
  if (!validSynth.supported) {
    cases.push({
      id: `${prefix}__valid`,
      name: `${target.toolName} (${targetKind}): valid representative fixture`,
      category,
      severity: 'info',
      toolId: target.toolId,
      targetKind,
      expectation: 'unavailable',
      reason: validSynth.reason ?? 'Insufficient schema evidence for valid fixture',
      evidenceRefs: target.evidenceRefs,
    });
  } else {
    cases.push({
      id: `${prefix}__valid`,
      name: `${target.toolName} (${targetKind}): accepts valid representative payload`,
      category,
      severity: 'medium',
      toolId: target.toolId,
      targetKind,
      expectation: 'valid',
      payload: validSynth.value,
      reason: 'Representative payload synthesized from schema constraints must validate',
      evidenceRefs: target.evidenceRefs,
    });
  }

  // Remaining mutation cases require an object schema with a base object
  const { primary } = getPrimaryType(schema);
  if (primary !== 'object') {
    return cases;
  }

  const baseObj: Record<string, unknown> =
    validSynth.supported &&
    validSynth.value !== null &&
    typeof validSynth.value === 'object' &&
    !Array.isArray(validSynth.value)
      ? (structuredClone(validSynth.value) as Record<string, unknown>)
      : {};

  // 3. Missing required properties
  for (const reqKey of [...(schema.required ?? [])].sort()) {
    const mutated = structuredClone(baseObj);
    delete mutated[reqKey];
    cases.push({
      id: `${prefix}__missing_${reqKey}`,
      name: `${target.toolName} (${targetKind}): rejects missing required "${reqKey}"`,
      category,
      severity: 'medium',
      toolId: target.toolId,
      targetKind,
      expectation: 'invalid',
      payload: mutated,
      reason: `Omitting required property "${reqKey}" must fail validation`,
      evidenceRefs: target.evidenceRefs,
    });
  }

  // 4. Additional properties prohibited
  if (schema.additionalProperties === false) {
    cases.push({
      id: `${prefix}__additional_props`,
      name: `${target.toolName} (${targetKind}): rejects unexpected additional property`,
      category,
      severity: 'medium',
      toolId: target.toolId,
      targetKind,
      expectation: 'invalid',
      payload: { ...baseObj, __unexpected_extra__: true },
      reason: 'additionalProperties: false must reject unknown properties',
      evidenceRefs: target.evidenceRefs,
    });
  }

  // 5. Per-property type, null, enum, boundary, format, and nested object checks
  const propEntries = Object.entries(schema.properties ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );

  for (const [propName, propSchema] of propEntries) {
    const propTypeInfo = getPrimaryType(propSchema);

    if (propTypeInfo.primary && propTypeInfo.primary !== 'null') {
      cases.push({
        id: `${prefix}__bad_type_${propName}`,
        name: `${target.toolName} (${targetKind}): rejects invalid type for "${propName}"`,
        category,
        severity: 'medium',
        toolId: target.toolId,
        targetKind,
        expectation: 'invalid',
        payload: { ...baseObj, [propName]: mismatchedValueForType(propTypeInfo.primary) },
        reason: `Mismatched type for "${propName}" (${propTypeInfo.primary}) must fail validation`,
        evidenceRefs: target.evidenceRefs,
      });

      if (!propTypeInfo.nullable) {
        cases.push({
          id: `${prefix}__null_rejected_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects null for non-nullable "${propName}"`,
          category,
          severity: 'medium',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: null },
          reason: `Non-nullable property "${propName}" must reject null`,
          evidenceRefs: target.evidenceRefs,
        });
      } else if (validSynth.supported) {
        cases.push({
          id: `${prefix}__null_accepted_${propName}`,
          name: `${target.toolName} (${targetKind}): accepts null for nullable "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'valid',
          payload: { ...baseObj, [propName]: null },
          reason: `Nullable property "${propName}" must accept null`,
          evidenceRefs: target.evidenceRefs,
        });
      }
    }

    if (Array.isArray(propSchema.enum) && propSchema.enum.length > 0) {
      cases.push({
        id: `${prefix}__bad_enum_${propName}`,
        name: `${target.toolName} (${targetKind}): rejects invalid enum for "${propName}"`,
        category,
        severity: 'medium',
        toolId: target.toolId,
        targetKind,
        expectation: 'invalid',
        payload: { ...baseObj, [propName]: '__INVALID_ENUM_VALUE__' },
        reason: `Value outside enum for "${propName}" must fail validation`,
        evidenceRefs: target.evidenceRefs,
      });
    }

    if (propTypeInfo.primary === 'string') {
      if (propSchema.minLength !== undefined && propSchema.minLength > 0) {
        cases.push({
          id: `${prefix}__min_len_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects string below minLength on "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: 'a'.repeat(propSchema.minLength - 1) },
          reason: `String shorter than minLength (${propSchema.minLength}) must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
      if (propSchema.maxLength !== undefined) {
        cases.push({
          id: `${prefix}__max_len_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects string above maxLength on "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: 'a'.repeat(propSchema.maxLength + 1) },
          reason: `String longer than maxLength (${propSchema.maxLength}) must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
      if (propSchema.format) {
        cases.push({
          id: `${prefix}__bad_format_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects invalid format "${propSchema.format}" on "${propName}"`,
          category,
          severity: 'medium',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: 'not-valid-format' },
          reason: `Invalid "${propSchema.format}" format on "${propName}" must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
    }

    if (propTypeInfo.primary === 'number' || propTypeInfo.primary === 'integer') {
      if (propSchema.minimum !== undefined) {
        cases.push({
          id: `${prefix}__min_num_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects value below minimum on "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: propSchema.minimum - 1 },
          reason: `Numeric value below minimum (${propSchema.minimum}) must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
      if (propSchema.maximum !== undefined) {
        cases.push({
          id: `${prefix}__max_num_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects value above maximum on "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: propSchema.maximum + 1 },
          reason: `Numeric value above maximum (${propSchema.maximum}) must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
    }

    if (propTypeInfo.primary === 'array') {
      if (propSchema.minItems !== undefined && propSchema.minItems > 0) {
        cases.push({
          id: `${prefix}__min_items_${propName}`,
          name: `${target.toolName} (${targetKind}): rejects array below minItems on "${propName}"`,
          category,
          severity: 'low',
          toolId: target.toolId,
          targetKind,
          expectation: 'invalid',
          payload: { ...baseObj, [propName]: [] },
          reason: `Array shorter than minItems (${propSchema.minItems}) must fail validation`,
          evidenceRefs: target.evidenceRefs,
        });
      }
      if (propSchema.maxItems !== undefined && propSchema.items) {
        const itemSynth = synthesizeValidValue(propSchema.items);
        if (itemSynth.supported) {
          cases.push({
            id: `${prefix}__max_items_${propName}`,
            name: `${target.toolName} (${targetKind}): rejects array above maxItems on "${propName}"`,
            category,
            severity: 'low',
            toolId: target.toolId,
            targetKind,
            expectation: 'invalid',
            payload: {
              ...baseObj,
              [propName]: Array.from({ length: propSchema.maxItems + 1 }, () =>
                structuredClone(itemSynth.value),
              ),
            },
            reason: `Array longer than maxItems (${propSchema.maxItems}) must fail validation`,
            evidenceRefs: target.evidenceRefs,
          });
        }
      }
    }

    // Nested object validation (one level deep)
    if (propTypeInfo.primary === 'object' && propSchema.additionalProperties === false) {
      const nestedBase =
        baseObj[propName] && typeof baseObj[propName] === 'object'
          ? (baseObj[propName] as Record<string, unknown>)
          : {};
      cases.push({
        id: `${prefix}__nested_extra_${propName}`,
        name: `${target.toolName} (${targetKind}): rejects invalid nested property in "${propName}"`,
        category,
        severity: 'medium',
        toolId: target.toolId,
        targetKind,
        expectation: 'invalid',
        payload: {
          ...baseObj,
          [propName]: { ...nestedBase, __unexpected_nested__: true },
        },
        reason: `Nested object "${propName}" prohibits additionalProperties`,
        evidenceRefs: target.evidenceRefs,
      });
    }
  }

  return cases;
}

export function generateInputSchemaCases(target: SchemaTargetInput): SchemaTestCaseSpec[] {
  return buildValidationCasesForSchema(target, target.inputSchema, 'input');
}
