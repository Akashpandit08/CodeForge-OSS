import type { EndpointInfo, FrameworkId, FunctionInfo } from '@codeforge/shared';
import type { AdapterType, BlueprintEndpoint } from '../types.js';

export interface AdapterSelectionInput {
  fn: FunctionInfo;
  endpoint?: EndpointInfo;
  framework?: FrameworkId;
}

export interface AdapterSelectionResult {
  adapterType: AdapterType;
  reason: string;
  warnings: string[];
  endpoint?: BlueprintEndpoint;
  framework?: FrameworkId;
}

export function selectAdapterForFunction(
  input: AdapterSelectionInput,
): AdapterSelectionResult {
  const { fn, endpoint, framework } = input;

  if (endpoint) {
    if (!endpoint.path || endpoint.path.trim().length === 0 || !endpoint.method) {
      return {
        adapterType: 'unsupported',
        reason: 'Detected endpoint metadata is incomplete (missing path or HTTP method)',
        warnings: ['Cannot construct HTTP adapter without valid method and path'],
        framework: endpoint.framework ?? framework,
      };
    }

    return {
      adapterType: 'http',
      reason: `Verified HTTP endpoint mapping (${endpoint.method} ${endpoint.path})`,
      warnings: [],
      framework: endpoint.framework ?? framework,
      endpoint: {
        endpointId: endpoint.id,
        method: endpoint.method,
        path: endpoint.path,
        controllerName: endpoint.controllerName,
        handlerName: endpoint.handlerName,
        parameters: [...endpoint.parameters],
      },
    };
  }

  if (fn.decorators.length > 0 || fn.className) {
    return {
      adapterType: 'unsupported',
      reason:
        'Framework-decorated or class-bound handler without a verified HTTP endpoint cannot be invoked directly',
      warnings: ['Direct invocation of controller/service class methods is disallowed'],
      framework,
    };
  }

  if (!fn.isExported) {
    return {
      adapterType: 'unsupported',
      reason: 'Internal/unexported function is not eligible for direct runtime invocation',
      warnings: ['Function must be exported/public to be invoked by an adapter'],
      framework,
    };
  }

  if (fn.language === 'typescript') {
    return {
      adapterType: 'direct_typescript',
      reason: 'Standalone exported TypeScript function eligible for direct TypeScript adapter',
      warnings: [],
      framework,
    };
  }

  if (fn.language === 'python') {
    return {
      adapterType: 'python_subprocess',
      reason: 'Standalone public Python function eligible for isolated Python subprocess bridge',
      warnings: ['Subprocess bridge is not a full security sandbox'],
      framework,
    };
  }

  return {
    adapterType: 'unsupported',
    reason: `Unsupported language "${String(fn.language)}"`,
    warnings: [],
    framework,
  };
}
