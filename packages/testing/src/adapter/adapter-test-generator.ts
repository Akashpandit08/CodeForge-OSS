import type { ToolBlueprint } from '@codeforge/mcp-generator';
import { synthesizeValidValue } from '../schema/input-schema-tests.js';
import type { JsonSchemaLike } from '../schema/schema-test-types.js';
import type { TestRegistry } from '../test-registry.js';
import type { TestCaseDefinition } from '../types.js';
import {
  executeWithTestableSecurityGate,
  TestableDirectTypeScriptAdapter,
  TestableHttpAdapter,
  TestablePythonBridgeAdapter,
} from './adapter-test-runner.js';
import type { AdapterTargetInput, AdapterTestCaseSpec } from './adapter-test-types.js';
import { generateDirectAdapterTests } from './direct-adapter-tests.js';
import { generateHttpAdapterTests } from './http-adapter-tests.js';
import {
  createMockPythonProcess,
  generatePythonAdapterTests,
} from './python-adapter-tests.js';

const MOCK_GATE_SECRET = 'sk-mock-gate-secret-123456789012';

export function blueprintsToAdapterTargets(blueprints: ToolBlueprint[]): AdapterTargetInput[] {
  return blueprints.map((bp) => ({
    toolId: bp.toolId,
    toolName: bp.toolName,
    adapterType: bp.adapterType,
    sourceFilePath: bp.sourceFilePath,
    sourceFunctionId: bp.sourceFunctionId,
    inputSchema: bp.inputSchema as JsonSchemaLike,
    authRequired: bp.authRequired,
    riskLevel: bp.riskLevel,
    approvalStatus: bp.approvalStatus,
    endpoint: bp.endpoint
      ? {
          endpointId: bp.endpoint.endpointId,
          method: bp.endpoint.method,
          path: bp.endpoint.path,
          handlerName: bp.endpoint.handlerName,
          parameters: bp.endpoint.parameters,
        }
      : undefined,
    evidenceRefs: bp.evidenceRefs,
  }));
}

function resolveValidPayload(schema: JsonSchemaLike): Record<string, unknown> {
  const synth = synthesizeValidValue(schema);
  if (
    synth.supported &&
    synth.value &&
    typeof synth.value === 'object' &&
    !Array.isArray(synth.value)
  ) {
    return synth.value as Record<string, unknown>;
  }
  return {};
}

function generateRuntimeAndPermissionTests(
  target: AdapterTargetInput,
): AdapterTestCaseSpec[] {
  const validPayload = resolveValidPayload(target.inputSchema);

  return [
    {
      id: `permissions.${target.toolId}.rejected_blocked`,
      name: `Runtime blocks rejected tool ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'permissions',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let adapterCalled = false;
        const outcome = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'rejected',
            authRequired: false,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => {
            adapterCalled = true;
            return 'should-not-run';
          },
        );

        if (!outcome.isError || adapterCalled) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'Rejected tool was permitted to execute',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Blocked rejected tool before adapter invocation',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `permissions.${target.toolId}.critical_unknown_blocked`,
      name: `Runtime blocks critical/unknown risk tool ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'permissions',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        for (const risk of ['critical', 'unknown'] as const) {
          let adapterCalled = false;
          const outcome = await executeWithTestableSecurityGate(
            {
              toolName: target.toolName,
              adapterType: target.adapterType,
              riskLevel: risk,
              approvalStatus: 'approved',
              authRequired: false,
              inputSchema: target.inputSchema,
              args: validPayload,
            },
            async () => {
              adapterCalled = true;
              return 'should-not-run';
            },
          );

          if (!outcome.isError || adapterCalled) {
            return {
              status: 'failed',
              severity: 'critical',
              message: `Tool with riskLevel="${risk}" was not blocked by runtime policy`,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Blocked critical and unknown risk levels regardless of approval flag',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `permissions.${target.toolId}.high_risk_approval`,
      name: `High-risk explicit approval enforcement for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'permissions',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const denied = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'high',
            approvalStatus: 'rejected',
            authRequired: false,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => 'unexpected',
        );
        const allowed = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'high',
            approvalStatus: 'approved_high_risk',
            authRequired: false,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => '{"ok":true}',
        );

        if (!denied.isError || allowed.isError) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'High-risk approval gate failed to distinguish rejected vs approved_high_risk',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Enforced explicit approval for high-risk execution',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `permissions.${target.toolId}.auth_enforcement`,
      name: `Authentication enforcement and secret protection for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'permissions',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const missingAuth = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'approved',
            authRequired: true,
            expectedAuthToken: MOCK_GATE_SECRET,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => 'should-not-run',
        );

        const wrongAuth = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'approved',
            authRequired: true,
            authToken: 'sk-wrong-token-123456789012',
            expectedAuthToken: MOCK_GATE_SECRET,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => 'should-not-run',
        );

        if (
          !missingAuth.isError ||
          !wrongAuth.isError ||
          missingAuth.text.includes(MOCK_GATE_SECRET) ||
          wrongAuth.text.includes(MOCK_GATE_SECRET)
        ) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'Authentication gate failed or exposed secret token',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Enforced authentication requirement without exposing secret tokens',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `runtime.${target.toolId}.input_validation_before_adapter`,
      name: `Input validation runs before adapter invocation for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'runtime',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let adapterInvoked = false;
        const outcome = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'approved',
            authRequired: false,
            inputSchema: target.inputSchema,
            args: ['not-an-object'],
          },
          async () => {
            adapterInvoked = true;
            return 'should-not-run';
          },
        );

        if (!outcome.isError || adapterInvoked) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Invalid input was not rejected before adapter invocation',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Rejected invalid input arguments before invoking adapter',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `runtime.${target.toolId}.timeout_and_redaction`,
      name: `Runtime timeout and secret redaction for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: target.adapterType,
      category: 'runtime',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const timeoutOutcome = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'approved',
            authRequired: false,
            timeoutMs: 25,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => new Promise((resolve) => setTimeout(() => resolve('late'), 200)),
        );

        const secretOutcome = await executeWithTestableSecurityGate(
          {
            toolName: target.toolName,
            adapterType: target.adapterType,
            riskLevel: 'low',
            approvalStatus: 'approved',
            authRequired: true,
            authToken: MOCK_GATE_SECRET,
            expectedAuthToken: MOCK_GATE_SECRET,
            inputSchema: target.inputSchema,
            args: validPayload,
          },
          async () => `result with ${MOCK_GATE_SECRET}`,
        );

        if (
          !timeoutOutcome.isError ||
          !timeoutOutcome.text.includes('timed out') ||
          secretOutcome.isError ||
          secretOutcome.text.includes(MOCK_GATE_SECRET)
        ) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Runtime timeout or secret redaction failed',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Enforced runtime execution timeout and scrubbed secrets from output',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
  ];
}

function generateIntegrationTest(target: AdapterTargetInput): AdapterTestCaseSpec {
  const validPayload = resolveValidPayload(target.inputSchema);

  return {
    id: `integration.${target.toolId}.mocked_pipeline`,
    name: `Mocked runtime + ${target.adapterType} adapter integration for ${target.toolName}`,
    toolId: target.toolId,
    adapterType: target.adapterType,
    category: 'integration',
    severity: 'high',
    evidenceRefs: target.evidenceRefs,
    run: async () => {
      if (
        target.adapterType === 'unsupported' ||
        target.approvalStatus === 'rejected' ||
        target.riskLevel === 'critical' ||
        target.riskLevel === 'unknown'
      ) {
        return {
          status: 'skipped',
          severity: 'info',
          message: `Skipped integration execution for ${target.toolName} (adapter=${target.adapterType}, approval=${target.approvalStatus}, risk=${target.riskLevel})`,
          evidenceRefs: target.evidenceRefs,
        };
      }

      const outcome = await executeWithTestableSecurityGate(
        {
          toolName: target.toolName,
          adapterType: target.adapterType,
          riskLevel: target.riskLevel,
          approvalStatus: target.approvalStatus,
          authRequired: target.authRequired,
          authToken: target.authRequired ? MOCK_GATE_SECRET : undefined,
          expectedAuthToken: target.authRequired ? MOCK_GATE_SECRET : undefined,
          inputSchema: target.inputSchema,
          args: validPayload,
        },
        async (validatedArgs) => {
          if (target.adapterType === 'http') {
            const httpAdapter = new TestableHttpAdapter({
              baseUrl: 'https://mock.codeforge.local/api',
              authToken: target.authRequired ? MOCK_GATE_SECRET : undefined,
              fetchFn: async () => ({
                ok: true,
                status: 200,
                text: async () => '{"ok":true}',
              }),
            });
            return httpAdapter.invoke(
              {
                method: target.endpoint?.method ?? 'GET',
                path: target.endpoint?.path ?? `/tools/${target.toolName}`,
                pathParameters: target.endpoint?.parameters ?? [],
                authRequired: target.authRequired,
              },
              validatedArgs,
            );
          }

          if (target.adapterType === 'direct_typescript') {
            const directAdapter = new TestableDirectTypeScriptAdapter({
              handlers: {
                [target.sourceFunctionId]: async () => ({ ok: true }),
              },
            });
            return directAdapter.invoke(
              {
                functionId: target.sourceFunctionId,
                functionName: target.toolName,
                targetModulePath: './fixtures/mock-direct-module.js',
              },
              validatedArgs,
            );
          }

          const pyAdapter = new TestablePythonBridgeAdapter({
            spawnFn: () =>
              createMockPythonProcess({
                stdoutChunks: [JSON.stringify({ ok: true, result: { ok: true } })],
                exitCode: 0,
              }),
          });
          return pyAdapter.invoke(
            {
              functionId: target.sourceFunctionId,
              modulePath: 'mock_module',
              functionName: 'mock_fn',
            },
            validatedArgs,
          );
        },
      );

      if (outcome.isError || outcome.text !== '{"ok":true}') {
        return {
          status: 'failed',
          severity: 'high',
          message: `Mocked integration pipeline failed: ${outcome.text}`,
          evidenceRefs: target.evidenceRefs,
        };
      }

      return {
        status: 'passed',
        severity: 'info',
        message: `Verified runtime security gate + mocked ${target.adapterType} adapter pipeline`,
        evidenceRefs: target.evidenceRefs,
      };
    },
  };
}

export function generateAdapterTestsForTarget(
  target: AdapterTargetInput,
): AdapterTestCaseSpec[] {
  const specs: AdapterTestCaseSpec[] = [];

  if (target.adapterType === 'http') {
    specs.push(...generateHttpAdapterTests(target));
  } else if (target.adapterType === 'direct_typescript') {
    specs.push(...generateDirectAdapterTests(target));
  } else if (target.adapterType === 'python_subprocess') {
    specs.push(...generatePythonAdapterTests(target));
  } else {
    specs.push({
      id: `adapter.unsupported.${target.toolId}`,
      name: `Unsupported adapter skipped for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'unsupported',
      category: 'adapter',
      severity: 'info',
      evidenceRefs: target.evidenceRefs,
      run: () => ({
        status: 'skipped',
        severity: 'info',
        message: `Adapter type "unsupported" is not executable for ${target.toolName}`,
        evidenceRefs: target.evidenceRefs,
      }),
    });
  }

  specs.push(...generateRuntimeAndPermissionTests(target));
  specs.push(generateIntegrationTest(target));

  return specs.sort((a, b) => a.id.localeCompare(b.id));
}

function toTestCaseDefinition(spec: AdapterTestCaseSpec): TestCaseDefinition {
  return {
    id: spec.id,
    name: spec.name,
    category: spec.category,
    severity: spec.severity,
    timeoutMs: spec.timeoutMs,
    toolId: spec.toolId,
    adapterType: spec.adapterType,
    handler: (ctx) => spec.run(ctx),
  };
}

export function registerAdapterTests(
  registry: TestRegistry,
  blueprints: ToolBlueprint[],
): AdapterTestCaseSpec[] {
  const targets = blueprintsToAdapterTargets(blueprints);
  const allSpecs: AdapterTestCaseSpec[] = [];

  for (const target of targets) {
    const specs = generateAdapterTestsForTarget(target);
    for (const spec of specs) {
      allSpecs.push(spec);
      registry.register(toTestCaseDefinition(spec));
    }
  }

  return allSpecs.sort((a, b) => a.id.localeCompare(b.id));
}
