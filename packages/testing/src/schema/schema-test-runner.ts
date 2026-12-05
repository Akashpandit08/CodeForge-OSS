import Ajv2020 from 'ajv/dist/2020.js';
import type { JsonSchemaLike, SchemaValidatorOptions } from './schema-test-types.js';

interface AjvCompiledValidator {
  (data: unknown): boolean;
  errors?: Array<{ instancePath?: string; message?: string }> | null;
}

interface AjvInstance {
  compile: (schema: Record<string, unknown>) => AjvCompiledValidator;
  addFormat: (name: string, format: RegExp | ((data: string) => boolean)) => AjvInstance;
}

type AjvConstructor = new (opts: Record<string, unknown>) => AjvInstance;

const AjvCtor = ((Ajv2020 as unknown as { default?: AjvConstructor }).default ??
  Ajv2020) as unknown as AjvConstructor;

const DEFAULT_MAX_SCHEMA_BYTES = 65_536;
const DEFAULT_MAX_PAYLOAD_BYTES = 65_536;

export interface SchemaCompilationResult {
  ok: boolean;
  validator?: AjvCompiledValidator;
  error?: string;
}

export interface PayloadValidationResult {
  valid: boolean;
  errors: string[];
}

export class SchemaTestRunner {
  private readonly maxSchemaBytes: number;
  private readonly maxPayloadBytes: number;
  private readonly ajv: AjvInstance;

  constructor(options: SchemaValidatorOptions = {}) {
    this.maxSchemaBytes = options.maxSchemaBytes ?? DEFAULT_MAX_SCHEMA_BYTES;
    this.maxPayloadBytes = options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES;
    this.ajv = new AjvCtor({ allErrors: true, strict: true, allowUnionTypes: true });
    this.registerStandardFormats();
  }

  private registerStandardFormats(): void {
    this.ajv.addFormat('email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
    this.ajv.addFormat(
      'uuid',
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    this.ajv.addFormat('uri', /^https?:\/\/[^\s/$.?#].[^\s]*$/i);
    this.ajv.addFormat(
      'date-time',
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
    );
  }

  compileSchema(schema: JsonSchemaLike): SchemaCompilationResult {
    let serialized: string;
    try {
      serialized = JSON.stringify(schema);
    } catch (err) {
      return {
        ok: false,
        error: `Schema is not JSON-serializable: ${(err as Error).message}`,
      };
    }

    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > this.maxSchemaBytes) {
      return {
        ok: false,
        error: `Schema size (${bytes} bytes) exceeds maximum limit (${this.maxSchemaBytes} bytes)`,
      };
    }

    try {
      const validator = this.ajv.compile(schema as Record<string, unknown>);
      return { ok: true, validator };
    } catch (err) {
      return {
        ok: false,
        error: (err as Error).message,
      };
    }
  }

  validatePayload(
    validator: AjvCompiledValidator,
    payload: unknown,
  ): PayloadValidationResult {
    let serialized: string;
    try {
      serialized = JSON.stringify(payload ?? null);
    } catch (err) {
      return {
        valid: false,
        errors: [`Payload is not JSON-serializable: ${(err as Error).message}`],
      };
    }

    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > this.maxPayloadBytes) {
      return {
        valid: false,
        errors: [
          `Fixture payload size (${bytes} bytes) exceeds maximum limit (${this.maxPayloadBytes} bytes)`,
        ],
      };
    }

    const ok = validator(payload);
    if (ok) {
      return { valid: true, errors: [] };
    }

    const errors = (validator.errors ?? []).map((e) =>
      `${e.instancePath || '/'} ${e.message ?? 'invalid'}`.trim(),
    );
    return { valid: false, errors };
  }
}
