import { TestableHttpAdapter } from './adapter-test-runner.js';
import type {
  AdapterTargetInput,
  AdapterTestCaseSpec,
  MockFetchRequestInit,
} from './adapter-test-types.js';

const MOCK_BASE_URL = 'https://mock.codeforge.local/api';
const MOCK_SECRET = 'sk-mock-http-secret-123456789012';

function resolveHttpEndpoint(target: AdapterTargetInput) {
  return {
    method: target.endpoint?.method ?? 'GET',
    path: target.endpoint?.path ?? `/tools/${target.toolName}`,
    pathParameters: target.endpoint?.parameters ?? [],
    authRequired: target.authRequired,
  };
}

export function generateHttpAdapterTests(target: AdapterTargetInput): AdapterTestCaseSpec[] {
  const endpoint = resolveHttpEndpoint(target);
  const prefix = `adapter.http.${target.toolId}`;

  return [
    {
      id: `${prefix}.method_and_url`,
      name: `HTTP method and URL construction for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let capturedUrl = '';
        let capturedInit: MockFetchRequestInit | undefined;
        const pathArgs: Record<string, unknown> = {};
        for (const param of endpoint.pathParameters) {
          pathArgs[param] = `val_${param}`;
        }

        const adapter = new TestableHttpAdapter({
          baseUrl: `${MOCK_BASE_URL}/`,
          authToken: target.authRequired ? MOCK_SECRET : undefined,
          fetchFn: async (url, init) => {
            capturedUrl = url;
            capturedInit = init;
            return { ok: true, status: 200, text: async () => '{"ok":true}' };
          },
        });

        await adapter.invoke(endpoint, pathArgs);
        if (!capturedUrl.startsWith(MOCK_BASE_URL)) {
          return {
            status: 'failed',
            severity: 'high',
            message: `Expected URL to start with ${MOCK_BASE_URL}, got ${capturedUrl}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        if (capturedInit?.method !== endpoint.method.toUpperCase()) {
          return {
            status: 'failed',
            severity: 'high',
            message: `Expected HTTP method ${endpoint.method.toUpperCase()}, got ${String(capturedInit?.method)}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: `Constructed ${capturedInit.method} ${capturedUrl} cleanly`,
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.path_params`,
      name: `HTTP path parameter substitution for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let capturedUrl = '';
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          authToken: MOCK_SECRET,
          fetchFn: async (url) => {
            capturedUrl = url;
            return { ok: true, status: 200, text: async () => '{}' };
          },
        });

        await adapter.invoke(
          { method: 'GET', path: '/items/:itemId/notes/{noteId}', pathParameters: ['itemId', 'noteId'], authRequired: false },
          { itemId: 'a/b', noteId: '42' },
        );

        if (!capturedUrl.includes('/items/a%2Fb/notes/42')) {
          return {
            status: 'failed',
            severity: 'high',
            message: `Path parameter substitution failed: ${capturedUrl}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Substituted and URI-encoded :param and {param} placeholders',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.query_serialization`,
      name: `HTTP query parameter serialization for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'medium',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let capturedUrl = '';
        let capturedBody: string | undefined;
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          fetchFn: async (url, init) => {
            capturedUrl = url;
            capturedBody = init?.body;
            return { ok: true, status: 200, text: async () => '[]' };
          },
        });

        await adapter.invoke(
          { method: 'GET', path: '/search', pathParameters: [], authRequired: false },
          { q: 'hello world', page: 2, omitted: undefined },
        );

        const parsed = new URL(capturedUrl);
        if (parsed.searchParams.get('q') !== 'hello world' || parsed.searchParams.get('page') !== '2' || capturedBody !== undefined) {
          return {
            status: 'failed',
            severity: 'medium',
            message: `Query serialization mismatch for GET: ${capturedUrl}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Serialized GET query parameters without sending a request body',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.body_and_headers`,
      name: `HTTP body serialization and headers for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'medium',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let capturedInit: MockFetchRequestInit | undefined;
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          fetchFn: async (_url, init) => {
            capturedInit = init;
            return { ok: true, status: 201, text: async () => '{"created":true}' };
          },
        });

        await adapter.invoke(
          { method: 'POST', path: '/records', pathParameters: [], authRequired: false },
          { name: 'alpha', count: 3 },
        );

        if (
          capturedInit?.headers?.Accept !== 'application/json' ||
          capturedInit?.headers?.['Content-Type'] !== 'application/json' ||
          capturedInit?.body !== '{"name":"alpha","count":3}'
        ) {
          return {
            status: 'failed',
            severity: 'medium',
            message: 'POST headers or JSON body did not match expected format',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Serialized JSON body and Accept/Content-Type headers accurately',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.auth_header_redaction`,
      name: `HTTP auth header handling without secret exposure for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let authHeader = '';
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          authToken: MOCK_SECRET,
          fetchFn: async (_url, init) => {
            authHeader = init?.headers?.Authorization ?? '';
            return { ok: true, status: 200, text: async () => `echo:${MOCK_SECRET}` };
          },
        });

        const output = await adapter.invoke(
          { method: 'GET', path: '/secure', pathParameters: [], authRequired: true },
          {},
        );

        if (authHeader !== `Bearer ${MOCK_SECRET}`) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'Authorization Bearer header was not attached to request',
            evidenceRefs: target.evidenceRefs,
          };
        }
        if (output.includes(MOCK_SECRET)) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'Secret token leaked in HTTP adapter output',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Attached Bearer auth header and redacted secret from output',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.json_empty_nonjson_responses`,
      name: `HTTP JSON, empty, and non-JSON response handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'medium',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const payloads = ['{"status":"ok"}', '', 'plain text response'];
        let idx = 0;
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          fetchFn: async () => ({
            ok: true,
            status: 200,
            text: async () => payloads[idx++] ?? '',
          }),
        });

        const jsonOut = await adapter.invoke({ method: 'GET', path: '/a', pathParameters: [], authRequired: false }, {});
        const emptyOut = await adapter.invoke({ method: 'GET', path: '/b', pathParameters: [], authRequired: false }, {});
        const textOut = await adapter.invoke({ method: 'GET', path: '/c', pathParameters: [], authRequired: false }, {});

        if (jsonOut !== '{"status":"ok"}' || emptyOut !== '' || textOut !== 'plain text response') {
          return {
            status: 'failed',
            severity: 'medium',
            message: 'Unexpected handling of JSON, empty, or plain-text HTTP responses',
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Handled JSON, empty, and non-JSON responses cleanly',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.http_4xx_5xx_and_redaction`,
      name: `HTTP 4xx/5xx error handling and redaction for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async (ctx) => {
        for (const status of [404, 503]) {
          const adapter = new TestableHttpAdapter({
            baseUrl: MOCK_BASE_URL,
            authToken: MOCK_SECRET,
            fetchFn: async () => ({
              ok: false,
              status,
              text: async () => `Upstream failure token=${MOCK_SECRET}`,
            }),
          });

          try {
            await adapter.invoke({ method: 'GET', path: '/fail', pathParameters: [], authRequired: true }, {});
            return {
              status: 'failed',
              severity: 'high',
              message: `Expected HTTP ${status} to throw an error`,
              evidenceRefs: target.evidenceRefs,
            };
          } catch (err) {
            const msg = ctx.redact(err instanceof Error ? err.message : String(err));
            if (!msg.includes(`HTTP ${status}`) || msg.includes(MOCK_SECRET)) {
              return {
                status: 'failed',
                severity: 'critical',
                message: `HTTP ${status} error was missing status or leaked secret`,
                errorDetails: msg,
                evidenceRefs: target.evidenceRefs,
              };
            }
          }
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Handled HTTP 4xx and 5xx errors with secret redaction',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.network_failure`,
      name: `HTTP network failure handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          fetchFn: async () => {
            throw new Error(`ECONNREFUSED ${MOCK_SECRET}`);
          },
        });

        try {
          await adapter.invoke({ method: 'GET', path: '/down', pathParameters: [], authRequired: false }, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected network failure to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('HTTP request failed') || msg.includes(MOCK_SECRET)) {
            return {
              status: 'failed',
              severity: 'high',
              message: 'Network failure error message was malformed or leaked secret',
              errorDetails: msg,
              evidenceRefs: target.evidenceRefs,
            };
          }
          return {
            status: 'passed',
            severity: 'info',
            message: 'Caught network failure and redacted sensitive details',
            evidenceRefs: target.evidenceRefs,
          };
        }
      },
    },
    {
      id: `${prefix}.timeout_and_cancellation`,
      name: `HTTP timeout and cancellation for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          timeoutMs: 30,
          fetchFn: async (_url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => reject(new Error('Aborted by signal')),
                { once: true },
              );
            }),
        });

        try {
          await adapter.invoke({ method: 'GET', path: '/slow', pathParameters: [], authRequired: false }, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected timed-out HTTP request to abort',
            evidenceRefs: target.evidenceRefs,
          };
        } catch {
          // Expected timeout abort; also test explicit AbortController cancellation
        }

        const controller = new AbortController();
        const cancelAdapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          timeoutMs: 5_000,
          fetchFn: async (_url, init) =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener(
                'abort',
                () => reject(new Error('Cancelled externally')),
                { once: true },
              );
            }),
        });
        setTimeout(() => controller.abort(), 15);
        try {
          await cancelAdapter.invoke(
            { method: 'GET', path: '/cancel', pathParameters: [], authRequired: false },
            {},
            controller.signal,
          );
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected external AbortSignal cancellation to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch {
          return {
            status: 'passed',
            severity: 'info',
            message: 'Enforced HTTP timeout and external AbortSignal cancellation',
            evidenceRefs: target.evidenceRefs,
          };
        }
      },
    },
    {
      id: `${prefix}.response_size_limit`,
      name: `HTTP response size limit enforcement for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'http',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        const adapter = new TestableHttpAdapter({
          baseUrl: MOCK_BASE_URL,
          maxResponseBytes: 64,
          fetchFn: async () => ({
            ok: true,
            status: 200,
            text: async () => 'x'.repeat(128),
          }),
        });

        try {
          await adapter.invoke({ method: 'GET', path: '/large', pathParameters: [], authRequired: false }, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected oversized HTTP response to be rejected',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('exceeded maximum size')) {
            return {
              status: 'failed',
              severity: 'high',
              message: `Unexpected error for oversized response: ${msg}`,
              evidenceRefs: target.evidenceRefs,
            };
          }
          return {
            status: 'passed',
            severity: 'info',
            message: 'Rejected oversized HTTP response payload',
            evidenceRefs: target.evidenceRefs,
          };
        }
      },
    },
  ];
}
