import type { TestCategory, TestEvidenceRef, TestSeverity } from '../types.js';

export interface JsonSchemaLike {
  $schema?: string;
  type?: string | string[];
  description?: string;
  enum?: Array<string | number | boolean>;
  properties?: Record<string, JsonSchemaLike>;
  required?: string[];
  additionalProperties?: boolean;
  items?: JsonSchemaLike;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  format?: string;
  [key: string]: unknown;
}

export interface SchemaTargetInput {
  toolId: string;
  toolName: string;
  inputSchema: JsonSchemaLike;
  outputSchema?: JsonSchemaLike;
  evidenceRefs?: TestEvidenceRef[];
}

export interface SchemaTestCaseSpec {
  id: string;
  name: string;
  category: Extract<TestCategory, 'schema' | 'input_validation' | 'output_validation'>;
  severity: TestSeverity;
  toolId: string;
  targetKind: 'input' | 'output';
  expectation: 'compile' | 'valid' | 'invalid' | 'unavailable';
  payload?: unknown;
  reason: string;
  evidenceRefs?: TestEvidenceRef[];
}

export interface SchemaValidatorOptions {
  maxSchemaBytes?: number;
  maxPayloadBytes?: number;
}
