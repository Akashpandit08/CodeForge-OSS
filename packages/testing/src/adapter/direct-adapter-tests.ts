import { TestableDirectTypeScriptAdapter } from './adapter-test-runner.js';
import type { AdapterTargetInput, AdapterTestCaseSpec } from './adapter-test-types.js';

const MOCK_SECRET = 'sk-mock-direct-secret-1234567890';
const MOCK_MODULE_PATH = './fixtures/mock-direct-module.js';

export function generateDirectAdapterTests(target: AdapterTargetInput): AdapterTestCaseSpec[] {
  const prefix = `adapter.direct.${target.toolId}`;

  return [
    {
      id: `${prefix}.module_resolution_and_args`,
      name: `Direct TS explicit module resolution and argument mapping for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'direct_typescript',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableDirectTypeScriptAdapter({
          modules: {
            [MOCK_MODULE_PATH]: {
              computeOrder: (a: number, b: string) => ({ a, b, ok: true }),
            },
          },
        });

        const result = await adapter.invoke(
          {
            functionId: target.sourceFunctionId,
            functionName: 'computeOrder',
            targetModulePath: MOCK_MODULE_PATH,
            parameterOrder: ['count', 'label'],
          },
          { label: 'widget', count: 5 },
        );

        if (result !== '{"a":5,"b":"widget","ok":true}') {
          return {
            status: 'failed',
            severity: 'high',
            message: `Unexpected serialized output: ${result}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Resolved explicit fixture export, mapped arguments in order, and serialized output',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.sync_exception_redaction`,
      name: `Direct TS synchronous exception handling and redaction for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'direct_typescript',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableDirectTypeScriptAdapter({
          modules: {
            [MOCK_MODULE_PATH]: {
              syncBoom: () => {
                throw new Error(`Sync failure with ${MOCK_SECRET}`);
              },
            },
          },
        });

        try {
          await adapter.invoke(
            {
              functionId: target.sourceFunctionId,
              functionName: 'syncBoom',
              targetModulePath: MOCK_MODULE_PATH,
            },
            {},
            [MOCK_SECRET],
          );
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected synchronous exception to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes(MOCK_SECRET) || !msg.includes('[REDACTED]')) {
            return {
              status: 'failed',
              severity: 'critical',
              message: 'Synchronous error leaked secret or was not redacted',
              errorDetails: msg,
              evidenceRefs: target.evidenceRefs,
            };
          }
          return {
            status: 'passed',
            severity: 'info',
            message: 'Caught synchronous exception and redacted secret',
            evidenceRefs: target.evidenceRefs,
          };
        }
      },
    },
    {
      id: `${prefix}.rejected_promise`,
      name: `Direct TS rejected promise handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'direct_typescript',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableDirectTypeScriptAdapter({
          modules: {
            [MOCK_MODULE_PATH]: {
              asyncFail: async () => {
                throw new Error(`Async rejection Bearer ${MOCK_SECRET}`);
              },
            },
          },
        });

        try {
          await adapter.invoke(
            {
              functionId: target.sourceFunctionId,
              functionName: 'asyncFail',
              targetModulePath: MOCK_MODULE_PATH,
            },
            {},
            [MOCK_SECRET],
          );
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected rejected promise to throw',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes(MOCK_SECRET) || !msg.includes('Async rejection')) {
            return {
              status: 'failed',
              severity: 'high',
              message: `Unexpected rejected promise error: ${msg}`,
              evidenceRefs: target.evidenceRefs,
            };
          }
          return {
            status: 'passed',
            severity: 'info',
            message: 'Handled rejected promise and redacted sensitive tokens',
            evidenceRefs: target.evidenceRefs,
          };
        }
      },
    },
    {
      id: `${prefix}.missing_export_and_invalid_metadata`,
      name: `Direct TS missing export and invalid metadata handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'direct_typescript',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableDirectTypeScriptAdapter({
          modules: {
            [MOCK_MODULE_PATH]: { existingFn: () => 'ok' },
          },
        });

        // 1. Missing export
        let missingCaught = false;
        try {
          await adapter.invoke(
            {
              functionId: target.sourceFunctionId,
              functionName: 'nonExistentFn',
              targetModulePath: MOCK_MODULE_PATH,
            },
            {},
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          missingCaught = msg.includes('not found');
        }
        if (!missingCaught) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected missing export to fail clearly',
            evidenceRefs: target.evidenceRefs,
          };
        }

        // 2. Invalid metadata (empty targetModulePath)
        let invalidMetaCaught = false;
        try {
          await adapter.invoke(
            {
              functionId: target.sourceFunctionId,
              functionName: 'existingFn',
              targetModulePath: '',
            },
            {},
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          invalidMetaCaught = msg.includes('Invalid direct target metadata');
        }
        if (!invalidMetaCaught) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected empty targetModulePath to be rejected',
            evidenceRefs: target.evidenceRefs,
          };
        }

        return {
          status: 'passed',
          severity: 'info',
          message: 'Rejected missing exports and invalid direct target metadata',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.timeout_and_output_serialization`,
      name: `Direct TS timeout and output size serialization for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'direct_typescript',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const timeoutAdapter = new TestableDirectTypeScriptAdapter({
          timeoutMs: 25,
          handlers: {
            [target.sourceFunctionId]: async () =>
              new Promise((resolve) => setTimeout(() => resolve('late'), 200)),
          },
        });

        let timedOut = false;
        try {
          await timeoutAdapter.invoke(
            {
              functionId: target.sourceFunctionId,
              functionName: target.toolName,
              targetModulePath: MOCK_MODULE_PATH,
            },
            {},
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          timedOut = msg.includes('timed out');
        }

        if (!timedOut) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected slow direct TypeScript handler to time out',
            evidenceRefs: target.evidenceRefs,
          };
        }

        const truncateAdapter = new TestableDirectTypeScriptAdapter({
          maxOutputBytes: 24,
          handlers: {
            [target.sourceFunctionId]: () => ({
              secret: MOCK_SECRET,
              payload: '0123456789abcdefghijklmnopqrstuvwxyz',
            }),
          },
        });

        const out = await truncateAdapter.invoke(
          {
            functionId: target.sourceFunctionId,
            functionName: target.toolName,
            targetModulePath: MOCK_MODULE_PATH,
          },
          {},
          [MOCK_SECRET],
        );

        if (out.includes(MOCK_SECRET) || !out.includes('[TRUNCATED]')) {
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected direct adapter output to redact secrets and truncate oversized text',
            evidenceRefs: target.evidenceRefs,
          };
        }

        return {
          status: 'passed',
          severity: 'info',
          message: 'Enforced direct TS timeout, secret redaction, and output size truncation',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
  ];
}
