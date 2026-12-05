import {
  spawn,
  type ChildProcess,
  type SpawnOptions,
  type StdioOptions,
} from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isPathInsideRoot, type Logger } from '@codeforge/shared';
import { redactRuntimeText, type RuntimeConfig } from './runtime-config.js';
import { RuntimeConfigError, RuntimeError } from './runtime-errors.js';
import { BaseCodeForgeRuntime } from './runtime-interface.js';
import type {
  RuntimeHealthReport,
  RuntimeHealthStatus,
  RuntimeValidationResult,
} from './runtime-types.js';

export type LocalSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

export interface LocalRuntimeOptions {
  nodeBin?: string;
  entryRelativePath?: string;
  stdioMode?: StdioOptions;
  stopTimeoutMs?: number;
  spawnFn?: LocalSpawnFn;
  onStderrLine?: (line: string) => void;
}

const REQUIRED_RUNTIME_DEPS = ['@modelcontextprotocol/server', 'ajv'] as const;

export class LocalRuntimeInterface extends BaseCodeForgeRuntime {
  private readonly nodeBin: string;
  private readonly entryRelativePath: string;
  private readonly stdioMode: StdioOptions;
  private readonly stopTimeoutMs: number;
  private readonly spawnFn: LocalSpawnFn;
  private readonly onStderrLine?: (line: string) => void;

  private resolvedDir: string | null = null;
  private realRootDir: string | null = null;
  private resolvedEntryPoint: string | null = null;
  private childProcess: ChildProcess | null = null;
  private lastExitCode: number | null = null;
  private lastExitSignal: NodeJS.Signals | null = null;
  private lastError: string | null = null;
  private packageName: string | null = null;

  constructor(
    config: RuntimeConfig,
    logger?: Logger,
    options: LocalRuntimeOptions = {},
  ) {
    if (config.mode !== 'local') {
      throw new RuntimeConfigError(
        `LocalRuntimeInterface requires mode="local", received "${config.mode}".`,
      );
    }
    super(config, logger);
    this.nodeBin = options.nodeBin ?? process.execPath;
    this.entryRelativePath = options.entryRelativePath ?? 'dist/server.js';
    this.stdioMode = options.stdioMode ?? ['pipe', 'pipe', 'pipe'];
    this.stopTimeoutMs = options.stopTimeoutMs ?? 2_000;
    this.spawnFn = options.spawnFn ?? spawn;
    this.onStderrLine = options.onStderrLine;
  }

  protected override isFoundationOnly(): boolean {
    return false;
  }

  public getChildProcess(): ChildProcess | null {
    return this.childProcess;
  }

  protected getSecurityBoundaries(): string[] {
    return [
      'Runs locally on customer machine; never uploads source code.',
      'Does not require a CodeForge cloud account for local execution.',
      'Validates realpath containment; blocks path traversal, symlink escapes, and .env targets.',
      'Requires pre-installed dependencies; never runs npm/pnpm install automatically.',
      'Uses shell-free process spawning (shell: false) with stdio MCP isolation.',
      'Preserves Phase 2 risk assessment and Phase 4 approval gates.',
      'Ordinary child processes are not OS security sandboxes.',
    ];
  }

  protected async onInitialize(signal?: AbortSignal): Promise<void> {
    this.assertNotAborted(signal, 'initialize');
    if (!this.config.generatedProjectDir) {
      throw new RuntimeConfigError('Local mode requires generatedProjectDir.');
    }
    this.resolvedDir = path.resolve(this.config.generatedProjectDir);
    this.lastError = null;
    this.lastExitCode = null;
    this.lastExitSignal = null;
    this.logger.info(`Local runtime initialized for ${this.resolvedDir}`);
  }

  protected async onValidate(): Promise<RuntimeValidationResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!this.resolvedDir) {
      errors.push('Local runtime has not been initialized.');
      return { valid: false, errors, warnings };
    }

    // 1. Directory & symlink check
    let realRoot: string;
    try {
      const stat = await fs.lstat(this.resolvedDir);
      if (stat.isSymbolicLink()) {
        errors.push(`Generated project directory must not be a symlink: ${this.resolvedDir}`);
        return { valid: false, errors, warnings };
      }
      if (!stat.isDirectory()) {
        errors.push(`Generated project path is not a directory: ${this.resolvedDir}`);
        return { valid: false, errors, warnings };
      }
      realRoot = await fs.realpath(this.resolvedDir);
      this.realRootDir = realRoot;
    } catch {
      errors.push(`Generated project directory does not exist: ${this.resolvedDir}`);
      return { valid: false, errors, warnings };
    }

    // 2. Validate package.json safely inside realRoot
    const pkgPath = path.join(realRoot, 'package.json');
    try {
      const pkgStat = await fs.lstat(pkgPath);
      if (pkgStat.isSymbolicLink()) {
        errors.push('package.json must not be a symlink.');
      } else {
        const pkgReal = await fs.realpath(pkgPath);
        if (!isPathInsideRoot(realRoot, pkgReal)) {
          errors.push('package.json resolves outside generated project root.');
        } else {
          const pkgRaw = await fs.readFile(pkgReal, 'utf8');
          const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
          if (typeof pkg.name !== 'string' || !pkg.name.trim()) {
            errors.push('Generated package.json is missing a valid "name" field.');
          } else {
            this.packageName = pkg.name;
          }
          if (!pkg.dependencies || typeof pkg.dependencies !== 'object') {
            errors.push('Generated package.json is missing "dependencies".');
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Invalid or missing package.json: ${redactRuntimeText(msg)}`);
    }

    // 3. Validate compiled entry point (dist/server.js) without symlink escape
    const candidateEntry = path.resolve(realRoot, this.entryRelativePath);
    if (!isPathInsideRoot(realRoot, candidateEntry)) {
      errors.push(`Entry point "${this.entryRelativePath}" escapes generated project root.`);
    } else {
      try {
        const entryStat = await fs.lstat(candidateEntry);
        if (entryStat.isSymbolicLink()) {
          errors.push(`Entry point "${this.entryRelativePath}" must not be a symlink.`);
        } else if (!entryStat.isFile()) {
          errors.push(`Entry point "${this.entryRelativePath}" is not a regular file.`);
        } else {
          const realEntry = await fs.realpath(candidateEntry);
          if (!isPathInsideRoot(realRoot, realEntry)) {
            errors.push(`Entry point "${this.entryRelativePath}" escapes project root.`);
          } else {
            this.resolvedEntryPoint = realEntry;
          }
        }
      } catch {
        errors.push(
          `Compiled MCP entry point "${this.entryRelativePath}" not found in "${realRoot}". Build the generated MCP project before serving.`,
        );
      }
    }

    // 4. Verify dependencies are installed (never auto-install)
    if (errors.length === 0) {
      const nodeModulesDir = path.join(realRoot, 'node_modules');
      try {
        const nmStat = await fs.stat(nodeModulesDir);
        if (!nmStat.isDirectory()) {
          errors.push('node_modules is not a directory. Install project dependencies manually.');
        } else {
          for (const dep of REQUIRED_RUNTIME_DEPS) {
            const depPath = path.join(nodeModulesDir, ...dep.split('/'));
            try {
              await fs.access(depPath);
            } catch {
              errors.push(
                `Missing required installed dependency "${dep}" in node_modules. Automatic installation is disabled.`,
              );
            }
          }
        }
      } catch {
        errors.push(
          'Dependencies are not installed (missing node_modules). Automatic installation is disabled.',
        );
      }
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  }

  protected async onStart(signal?: AbortSignal): Promise<void> {
    this.assertNotAborted(signal, 'start');
    if (!this.realRootDir || !this.resolvedEntryPoint) {
      throw new RuntimeConfigError('Local runtime must be validated before starting.');
    }

    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CODEFORGE_TOOL_TIMEOUT_MS: String(this.config.timeoutMs),
      CODEFORGE_MAX_CONCURRENCY: String(this.config.maxConcurrentExecutions),
    };

    const explicitSecrets: string[] = [];
    if (this.config.auth.tokenEnvVar && process.env[this.config.auth.tokenEnvVar]) {
      explicitSecrets.push(process.env[this.config.auth.tokenEnvVar]!);
    }
    for (const [targetKey, envName] of Object.entries(this.config.envVarRefs)) {
      const val = process.env[envName];
      if (val !== undefined) {
        childEnv[targetKey] = val;
        explicitSecrets.push(val);
      }
    }

    let child: ChildProcess;
    try {
      child = this.spawnFn(this.nodeBin, [this.resolvedEntryPoint], {
        cwd: this.realRootDir,
        env: childEnv,
        stdio: this.stdioMode,
        shell: false,
      });
    } catch (err) {
      const msg = redactRuntimeText(err instanceof Error ? err.message : String(err), explicitSecrets);
      this.lastError = msg;
      throw new RuntimeError(`Failed to spawn local MCP server: ${msg}`, 'RUNTIME_SPAWN_FAILED', err);
    }

    this.childProcess = child;

    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer | string) => {
        const text = redactRuntimeText(
          Buffer.isBuffer(chunk) ? chunk.toString('utf8') : chunk,
          explicitSecrets,
        );
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) {
            this.onStderrLine?.(trimmed);
            this.logger.error(`[local-mcp] ${trimmed}`);
          }
        }
      });
    }

    await new Promise<void>((resolve, reject) => {
      let settled = false;

      const finishOk = () => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        resolve();
      };

      const onError = (err: Error) => {
        const msg = redactRuntimeText(err.message, explicitSecrets);
        this.lastError = msg;
        if (!settled) {
          settled = true;
          clearTimeout(startupTimer);
          reject(
            new RuntimeError(
              `Local MCP server process error: ${msg}`,
              'RUNTIME_PROCESS_ERROR',
              err,
            ),
          );
        }
      };

      const onExit = (code: number | null, exitSignal: NodeJS.Signals | null) => {
        this.lastExitCode = code;
        this.lastExitSignal = exitSignal;
        if (!settled && code !== null && code !== 0) {
          settled = true;
          clearTimeout(startupTimer);
          reject(
            new RuntimeError(
              `Local MCP server exited prematurely with code ${code}`,
              'RUNTIME_PREMATURE_EXIT',
            ),
          );
        }
      };

      const startupTimer = setTimeout(finishOk, 50);
      child.once('spawn', finishOk);
      child.once('error', onError);
      child.once('exit', onExit);
    });

    this.logger.info(`Local MCP server started (${this.packageName ?? this.config.projectId}).`);
  }

  protected async onHealthCheck(uptimeMs: number): Promise<RuntimeHealthReport> {
    const childAlive =
      this.childProcess !== null &&
      this.childProcess.exitCode === null &&
      this.childProcess.signalCode === null &&
      this.lastExitCode === null;

    let status: RuntimeHealthStatus = 'degraded';
    if (this._state === 'running' && childAlive) {
      status = 'healthy';
    } else if (
      this._state === 'error' ||
      this._state === 'stopped' ||
      (this._state === 'running' && !childAlive)
    ) {
      status = 'unhealthy';
    }

    return {
      mode: 'local',
      state: this._state,
      status,
      checkedAt: new Date().toISOString(),
      uptimeMs,
      details: {
        transport: this.config.transport,
        maxConcurrentExecutions: this.config.maxConcurrentExecutions,
        timeoutMs: this.config.timeoutMs,
        requiresCloudAccount: false,
        foundationOnly: false,
        processAlive: childAlive,
        pid: this.childProcess?.pid ?? 0,
        exitSignal: this.lastExitSignal ?? 'none',
      },
      warnings: this.lastError ? [this.lastError] : [],
    };
  }

  protected async onStop(reason: string): Promise<void> {
    this.logger.info(`Stopping local MCP server: ${reason}`);
    const child = this.childProcess;
    if (!child) {
      return;
    }

    if (child.exitCode !== null || child.signalCode !== null) {
      this.childProcess = null;
      return;
    }

    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) return;
        finished = true;
        clearTimeout(killTimer);
        this.childProcess = null;
        resolve();
      };

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore already exited
        }
        done();
      }, this.stopTimeoutMs);

      child.once('close', done);
      child.once('exit', done);

      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
    });
  }

  protected async onDispose(): Promise<void> {
    await this.onStop('Disposing local runtime');
    this.resolvedDir = null;
    this.realRootDir = null;
    this.resolvedEntryPoint = null;
  }
}
