import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';
import type { ApprovalStatus, BlueprintRiskLevel } from '@codeforge/mcp-generator';
import type {
  TestAdapterType,
  TestEvidenceRef,
  TestExecutionContext,
  TestHandlerOutcome,
  TestSeverity,
} from '../types.js';
import type { JsonSchemaLike } from '../schema/schema-test-types.js';

export type AdapterTestCategory = 'adapter' | 'runtime' | 'permissions' | 'integration';

export interface AdapterEndpointDescriptor {
  endpointId: string;
  method: string;
  path: string;
  handlerName: string;
  parameters: string[];
}

export interface AdapterTargetInput {
  toolId: string;
  toolName: string;
  adapterType: TestAdapterType;
  sourceFilePath: string;
  sourceFunctionId: string;
  inputSchema: JsonSchemaLike;
  authRequired: boolean;
  riskLevel: BlueprintRiskLevel;
  approvalStatus: ApprovalStatus;
  endpoint?: AdapterEndpointDescriptor;
  evidenceRefs: TestEvidenceRef[];
}

export interface AdapterTestCaseSpec {
  id: string;
  name: string;
  toolId: string;
  adapterType: TestAdapterType;
  category: AdapterTestCategory;
  severity: TestSeverity;
  timeoutMs?: number;
  evidenceRefs: TestEvidenceRef[];
  run: (ctx: TestExecutionContext) => Promise<TestHandlerOutcome> | TestHandlerOutcome;
}

export interface MockHttpResponse {
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  text: () => Promise<string>;
}

export interface MockFetchRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}

export type MockFetchFn = (url: string, init?: MockFetchRequestInit) => Promise<MockHttpResponse>;

export interface HttpTestAdapterConfig {
  baseUrl?: string;
  authToken?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  fetchFn: MockFetchFn;
}

export interface HttpEndpointTestDescriptor {
  method: string;
  path: string;
  pathParameters: string[];
  authRequired: boolean;
}

export type DirectFunctionHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

export interface DirectTargetDescriptor {
  functionId: string;
  functionName: string;
  targetModulePath: string;
  parameterOrder?: string[];
}

export interface DirectTestAdapterConfig {
  handlers?: Record<string, DirectFunctionHandler>;
  modules?: Record<string, Record<string, unknown>>;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface PythonTargetDescriptor {
  functionId: string;
  modulePath: string;
  functionName: string;
}

export type MockSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

export interface PythonTestAdapterConfig {
  pythonBin?: string;
  bridgeScriptPath?: string;
  workingDir?: string;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  spawnFn: MockSpawnFn;
}

export interface RuntimeAuditEvent {
  timestamp: string;
  toolName: string;
  adapterType: TestAdapterType;
  riskLevel: string;
  status: 'allowed' | 'denied' | 'success' | 'error';
  durationMs: number;
  reason?: string;
}

export interface RuntimePolicyExecutionInput {
  toolName: string;
  adapterType: TestAdapterType;
  riskLevel: BlueprintRiskLevel;
  approvalStatus: ApprovalStatus;
  authRequired: boolean;
  authToken?: string;
  expectedAuthToken?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  inputSchema: JsonSchemaLike;
  args: unknown;
  onAudit?: (event: RuntimeAuditEvent) => void;
}
