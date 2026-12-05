import type { ChildProcessWithoutNullStreams, SpawnOptionsWithoutStdio } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { TestablePythonBridgeAdapter } from './adapter-test-runner.js';
import type { AdapterTargetInput, AdapterTestCaseSpec, MockSpawnFn } from './adapter-test-types.js';

const MOCK_SECRET = 'sk-mock-python-secret-1234567890';

interface MockSpawnOutcome {
  stdoutChunks?: string[];
  stderrChunks?: string[];
  exitCode?: number | null;
  signal?: NodeJS.Signals | null;
  emitError?: NodeJS.ErrnoException;
  hang?: boolean;
  onStdin?: (payload: string) => void;
  onKill?: (signal?: NodeJS.Signals | number) => void;
}

export function createMockPythonProcess(
  outcome: MockSpawnOutcome,
): ChildProcessWithoutNullStreams {
  const emitter = new EventEmitter();
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  const stdinChunks: Buffer[] = [];
  stdin.on('data', (chunk: Buffer) => {
    stdinChunks.push(chunk);
  });
  stdin.on('finish', () => {
    const payload = Buffer.concat(stdinChunks).toString('utf8');
    outcome.onStdin?.(payload);

    if (outcome.emitError) {
      queueMicrotask(() => {
        emitter.emit('error', outcome.emitError);
      });
      return;
    }

    if (outcome.hang) {
      return;
    }

    queueMicrotask(() => {
      for (const chunk of outcome.stdoutChunks ?? []) {
        stdout.write(chunk);
      }
      for (const chunk of outcome.stderrChunks ?? []) {
        stderr.write(chunk);
      }
      stdout.end();
      stderr.end();
      emitter.emit('close', outcome.exitCode ?? 0, outcome.signal ?? null);
    });
  });

  const child = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    kill: (sig?: NodeJS.Signals | number) => {
      outcome.onKill?.(sig);
      return true;
    },
  });

  return child as unknown as ChildProcessWithoutNullStreams;
}

function buildSafeModulePath(sourceFilePath: string): string {
  const normalized = sourceFilePath
    .replace(/\.py$/i, '')
    .replace(/[\\/]+/g, '.')
    .replace(/[^A-Za-z0-9_.]/g, '_');
  return /^[A-Za-z_]/.test(normalized) ? normalized : `pkg.${normalized}`;
}

export function generatePythonAdapterTests(target: AdapterTargetInput): AdapterTestCaseSpec[] {
  const prefix = `adapter.python.${target.toolId}`;
  const validDescriptor = {
    functionId: target.sourceFunctionId,
    modulePath: buildSafeModulePath(target.sourceFilePath),
    functionName: target.toolName.replace(/[^A-Za-z0-9_]/g, '_') || 'run_tool',
  };

  return [
    {
      id: `${prefix}.stdin_stdout_and_shell_false`,
      name: `Python bridge stdin/stdout JSON protocol and shell:false for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'python_subprocess',
      category: 'adapter',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let capturedStdin = '';
        let capturedOptions: SpawnOptionsWithoutStdio | undefined;
        let capturedArgs: readonly string[] = [];

        const spawnFn: MockSpawnFn = (_cmd, args, opts) => {
          capturedArgs = args;
          capturedOptions = opts;
          return createMockPythonProcess({
            stdoutChunks: [JSON.stringify({ ok: true, result: { answer: 42 } })],
            exitCode: 0,
            onStdin: (payload) => {
              capturedStdin = payload;
            },
          });
        };

        const adapter = new TestablePythonBridgeAdapter({
          pythonBin: 'python3',
          bridgeScriptPath: '/mock-sandbox/python/codeforge_bridge.py',
          workingDir: '/mock-sandbox',
          spawnFn,
        });

        const output = await adapter.invoke(validDescriptor, { x: 10 });
        const parsedReq = JSON.parse(capturedStdin) as Record<string, unknown>;

        if (capturedOptions?.shell !== false || capturedArgs.length !== 1) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'Python bridge did not enforce shell: false with explicit argument array',
            evidenceRefs: target.evidenceRefs,
          };
        }
        if (
          parsedReq.modulePath !== validDescriptor.modulePath ||
          parsedReq.functionName !== validDescriptor.functionName ||
          output !== '{"answer":42}'
        ) {
          return {
            status: 'failed',
            severity: 'high',
            message: `Python stdin/stdout protocol mismatch: ${output}`,
            evidenceRefs: target.evidenceRefs,
          };
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Verified shell: false, argument array, and JSON stdin/stdout contract',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.invalid_json_and_empty_output`,
      name: `Python bridge invalid JSON and empty output handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'python_subprocess',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        for (const [label, stdoutChunks, expectedMatch] of [
          ['invalid JSON', ['not-json{{{'], 'invalid JSON'],
          ['empty output', ['   '], 'empty output'],
        ] as const) {
          const adapter = new TestablePythonBridgeAdapter({
            spawnFn: () =>
              createMockPythonProcess({
                stdoutChunks: [...stdoutChunks],
                exitCode: 0,
              }),
          });
          try {
            await adapter.invoke(validDescriptor, {});
            return {
              status: 'failed',
              severity: 'high',
              message: `Expected ${label} to fail`,
              evidenceRefs: target.evidenceRefs,
            };
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (!msg.includes(expectedMatch)) {
              return {
                status: 'failed',
                severity: 'high',
                message: `Unexpected error for ${label}: ${msg}`,
                evidenceRefs: target.evidenceRefs,
              };
            }
          }
        }
        return {
          status: 'passed',
          severity: 'info',
          message: 'Rejected invalid JSON and empty stdout from Python bridge',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.nonzero_exit_crash_and_stderr_redaction`,
      name: `Python bridge non-zero exit, signal crash, and stderr redaction for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'python_subprocess',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        // 1. Non-zero exit with secret in stderr
        const exitAdapter = new TestablePythonBridgeAdapter({
          spawnFn: () =>
            createMockPythonProcess({
              stderrChunks: [`Traceback: token=${MOCK_SECRET}`],
              exitCode: 1,
            }),
        });

        try {
          await exitAdapter.invoke(validDescriptor, {}, [MOCK_SECRET]);
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected non-zero exit code to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('exited with code 1') || msg.includes(MOCK_SECRET)) {
            return {
              status: 'failed',
              severity: 'critical',
              message: 'Non-zero exit error was malformed or leaked secret from stderr',
              errorDetails: msg,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }

        // 2. Process crash via signal
        const crashAdapter = new TestablePythonBridgeAdapter({
          spawnFn: () =>
            createMockPythonProcess({
              stderrChunks: ['Segmentation fault'],
              exitCode: null,
              signal: 'SIGSEGV',
            }),
        });

        try {
          await crashAdapter.invoke(validDescriptor, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected signal crash to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('terminated by signal SIGSEGV')) {
            return {
              status: 'failed',
              severity: 'high',
              message: `Unexpected crash message: ${msg}`,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }

        return {
          status: 'passed',
          severity: 'info',
          message: 'Handled non-zero exit, signal crash, and stderr secret redaction',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.timeout_and_oversized_streams`,
      name: `Python bridge timeout termination and stream size limits for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'python_subprocess',
      category: 'adapter',
      severity: 'high',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let killSignal: NodeJS.Signals | number | undefined;
        const timeoutAdapter = new TestablePythonBridgeAdapter({
          timeoutMs: 25,
          spawnFn: () =>
            createMockPythonProcess({
              hang: true,
              onKill: (sig) => {
                killSignal = sig;
              },
            }),
        });

        try {
          await timeoutAdapter.invoke(validDescriptor, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected hanging Python bridge to time out',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('timed out') || killSignal !== 'SIGTERM') {
            return {
              status: 'failed',
              severity: 'high',
              message: `Expected SIGTERM timeout, got ${msg} (signal=${String(killSignal)})`,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }

        const oversizedAdapter = new TestablePythonBridgeAdapter({
          maxStdoutBytes: 32,
          spawnFn: () =>
            createMockPythonProcess({
              stdoutChunks: ['x'.repeat(128)],
              exitCode: 0,
            }),
        });

        try {
          await oversizedAdapter.invoke(validDescriptor, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected oversized stdout to be rejected',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('stdout exceeded')) {
            return {
              status: 'failed',
              severity: 'high',
              message: `Unexpected oversized stdout error: ${msg}`,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }

        return {
          status: 'passed',
          severity: 'info',
          message: 'Enforced SIGTERM timeout termination and stdout byte limits',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
    {
      id: `${prefix}.invalid_names_and_missing_python`,
      name: `Python bridge identifier validation and missing binary handling for ${target.toolName}`,
      toolId: target.toolId,
      adapterType: 'python_subprocess',
      category: 'adapter',
      severity: 'critical',
      evidenceRefs: target.evidenceRefs,
      run: async () => {
        let spawnCalled = false;
        const injectionAdapter = new TestablePythonBridgeAdapter({
          spawnFn: () => {
            spawnCalled = true;
            return createMockPythonProcess({ exitCode: 0, stdoutChunks: ['{"ok":true}'] });
          },
        });

        for (const bad of [
          { ...validDescriptor, modulePath: 'os; rm -rf /' },
          { ...validDescriptor, functionName: 'bad$(whoami)' },
        ]) {
          try {
            await injectionAdapter.invoke(bad, {});
            return {
              status: 'failed',
              severity: 'critical',
              message: 'Expected invalid Python module/function identifier to be rejected',
              evidenceRefs: target.evidenceRefs,
            };
          } catch {
            // Expected
          }
        }
        if (spawnCalled) {
          return {
            status: 'failed',
            severity: 'critical',
            message: 'spawnFn was called despite invalid Python identifier',
            evidenceRefs: target.evidenceRefs,
          };
        }

        const missingBinAdapter = new TestablePythonBridgeAdapter({
          pythonBin: 'python3-missing-test',
          spawnFn: () => {
            const err: NodeJS.ErrnoException = new Error('spawn python3-missing-test ENOENT');
            err.code = 'ENOENT';
            return createMockPythonProcess({ emitError: err });
          },
        });

        try {
          await missingBinAdapter.invoke(validDescriptor, {});
          return {
            status: 'failed',
            severity: 'high',
            message: 'Expected missing Python binary to reject',
            evidenceRefs: target.evidenceRefs,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!msg.includes('ENOENT')) {
            return {
              status: 'failed',
              severity: 'high',
              message: `Unexpected error for missing Python binary: ${msg}`,
              evidenceRefs: target.evidenceRefs,
            };
          }
        }

        return {
          status: 'passed',
          severity: 'info',
          message: 'Blocked shell-injection identifiers before spawn and handled missing Python ENOENT',
          evidenceRefs: target.evidenceRefs,
        };
      },
    },
  ];
}
