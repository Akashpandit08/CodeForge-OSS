export function emitPythonBridgeAdapter(): string {
  return `import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { sanitizeOutputText } from '../security/output-sanitizer.js';

const MODULE_PATH_REGEX = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const FUNCTION_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_STDOUT_BYTES = 1_048_576;
const MAX_STDERR_BYTES = 65_536;

export interface PythonTargetDescriptor {
  functionId: string;
  modulePath: string;
  functionName: string;
}

export interface PythonBridgeConfig {
  pythonBin?: string;
  bridgeScriptPath?: string;
  workingDir?: string;
  timeoutMs?: number;
  spawnFn?: typeof spawn;
}

export class PythonBridgeAdapter {
  private readonly pythonBin: string;
  private readonly bridgeScriptPath: string;
  private readonly workingDir: string;
  private readonly timeoutMs: number;
  private readonly spawnFn: typeof spawn;

  constructor(config: PythonBridgeConfig = {}) {
    this.pythonBin = config.pythonBin ?? process.env.CODEFORGE_PYTHON_BIN ?? 'python3';
    this.bridgeScriptPath =
      config.bridgeScriptPath ??
      path.resolve(process.cwd(), 'python', 'codeforge_bridge.py');
    this.workingDir =
      config.workingDir ?? process.env.CODEFORGE_PYTHON_WORKDIR ?? process.cwd();
    this.timeoutMs =
      config.timeoutMs ?? Number(process.env.CODEFORGE_PYTHON_TIMEOUT_MS ?? 10_000);
    this.spawnFn = config.spawnFn ?? spawn;
  }

  async invoke(
    descriptor: PythonTargetDescriptor,
    args: Record<string, unknown>,
  ): Promise<string> {
    if (!MODULE_PATH_REGEX.test(descriptor.modulePath)) {
      throw new Error(\`Invalid Python module path "\${descriptor.modulePath}"\`);
    }
    if (!FUNCTION_NAME_REGEX.test(descriptor.functionName)) {
      throw new Error(\`Invalid Python function name "\${descriptor.functionName}"\`);
    }

    const requestPayload = JSON.stringify({
      functionId: descriptor.functionId,
      modulePath: descriptor.modulePath,
      functionName: descriptor.functionName,
      args,
    });

    const sanitizedEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      PYTHONPATH: process.env.PYTHONPATH ?? this.workingDir,
      PYTHONIOENCODING: 'utf-8',
    };

    return new Promise<string>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = this.spawnFn(this.pythonBin, [this.bridgeScriptPath], {
          cwd: this.workingDir,
          env: sanitizedEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        });
      } catch (err) {
        reject(new Error(\`Failed to start Python bridge: \${sanitizeOutputText((err as Error).message)}\`));
        return;
      }

      let stdoutBytes = 0;
      let stderrBytes = 0;
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;

      const finishError = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      };

      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore kill errors on already exited process
        }
        finishError(new Error(\`Python bridge execution timed out after \${this.timeoutMs}ms\`));
      }, this.timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.byteLength;
        if (stdoutBytes > MAX_STDOUT_BYTES) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore
          }
          finishError(new Error(\`Python bridge stdout exceeded \${MAX_STDOUT_BYTES} bytes\`));
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.byteLength;
        if (stderrBytes <= MAX_STDERR_BYTES) {
          stderrChunks.push(chunk);
        }
      });

      child.on('error', (err) => {
        finishError(
          new Error(\`Python bridge process error: \${sanitizeOutputText(err.message)}\`),
        );
      });

      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        const stderrText = sanitizeOutputText(Buffer.concat(stderrChunks).toString('utf8'));
        if (signal) {
          reject(new Error(\`Python bridge terminated by signal \${signal}: \${stderrText}\`));
          return;
        }

        const stdoutText = Buffer.concat(stdoutChunks).toString('utf8').trim();
        if (code !== 0) {
          reject(
            new Error(
              \`Python bridge exited with code \${String(code)}: \${stderrText || sanitizeOutputText(stdoutText)}\`,
            ),
          );
          return;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(stdoutText);
        } catch {
          reject(new Error('Python bridge returned invalid JSON output'));
          return;
        }

        if (
          typeof parsed !== 'object' ||
          parsed === null ||
          typeof (parsed as { ok?: unknown }).ok !== 'boolean'
        ) {
          reject(new Error('Python bridge returned malformed contract response'));
          return;
        }

        const contract = parsed as { ok: boolean; result?: unknown; error?: string };
        if (!contract.ok) {
          reject(
            new Error(
              sanitizeOutputText(contract.error ?? 'Python function returned an error'),
            ),
          );
          return;
        }

        const serialized =
          typeof contract.result === 'string'
            ? contract.result
            : JSON.stringify(contract.result ?? null);
        resolve(sanitizeOutputText(serialized));
      });

      child.stdin.write(requestPayload, 'utf8');
      child.stdin.end();
    });
  }
}
`;
}

export function emitPythonBridgeScript(): string {
  return `import asyncio
import importlib
import inspect
import json
import re
import sys

MODULE_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.]*$")
FUNC_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


def write_response(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload))
    sys.stdout.flush()


def main() -> int:
    try:
        raw = sys.stdin.read()
        req = json.loads(raw)
        module_path = req.get("modulePath", "")
        function_name = req.get("functionName", "")
        args = req.get("args", {})

        if not isinstance(module_path, str) or not MODULE_RE.match(module_path):
            write_response({"ok": False, "error": "Invalid modulePath"})
            return 1
        if not isinstance(function_name, str) or not FUNC_RE.match(function_name):
            write_response({"ok": False, "error": "Invalid functionName"})
            return 1
        if not isinstance(args, dict):
            write_response({"ok": False, "error": "args must be a JSON object"})
            return 1

        mod = importlib.import_module(module_path)
        fn = getattr(mod, function_name, None)
        if fn is None or not callable(fn):
            write_response({"ok": False, "error": f"Callable '{function_name}' not found"})
            return 1

        if inspect.iscoroutinefunction(fn):
            result = asyncio.run(fn(**args))
        else:
            result = fn(**args)

        write_response({"ok": True, "result": result})
        return 0
    except Exception as exc:
        sys.stderr.write(f"[codeforge-python-bridge] {type(exc).__name__}: {exc}\\n")
        write_response({"ok": False, "error": f"{type(exc).__name__}: {exc}"})
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
`;
}
