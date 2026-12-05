export function emitDirectTypeScriptAdapter(): string {
  return `import { sanitizeOutputText } from '../security/output-sanitizer.js';

export type DirectFunctionHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export interface DirectTargetDescriptor {
  functionId: string;
  functionName: string;
  targetModulePath: string;
}

/**
 * Registry of explicitly configured direct TypeScript invocation targets.
 * Never uses dynamic code evaluation or arbitrary imports without an explicit target mapping.
 */
export class DirectTypeScriptAdapter {
  private readonly handlers = new Map<string, DirectFunctionHandler>();

  registerHandler(functionId: string, handler: DirectFunctionHandler): void {
    this.handlers.set(functionId, handler);
  }

  async invoke(
    descriptor: DirectTargetDescriptor,
    args: Record<string, unknown>,
  ): Promise<string> {
    if (!descriptor.targetModulePath) {
      throw new Error(\`No explicit target module path configured for "\${descriptor.functionName}".\`);
    }

    let handler = this.handlers.get(descriptor.functionId);
    if (!handler) {
      const mod = (await import(descriptor.targetModulePath)) as Record<string, unknown>;
      const candidate = mod[descriptor.functionName];
      if (typeof candidate !== 'function') {
        throw new Error(
          \`Exported function "\${descriptor.functionName}" not found in "\${descriptor.targetModulePath}".\`,
        );
      }
      handler = async (input) => {
        const orderedArgs = Object.values(input);
        return (candidate as (...fnArgs: unknown[]) => unknown)(...orderedArgs);
      };
    }

    const result = await handler(args);
    const serialized = typeof result === 'string' ? result : JSON.stringify(result);
    return sanitizeOutputText(serialized ?? 'null');
  }
}
`;
}
