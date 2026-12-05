import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analyzeProject, scanProject } from '@codeforge/core';
import {
  buildToolBlueprints,
  emitTypeScriptMcpProject,
  validateGeneratedMcpProject,
  writeGeneratedMcpProject,
} from '@codeforge/mcp-generator';
import { createTempProject } from '@codeforge/testing';

const execFileAsync = promisify(execFile);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Phase 4 – Milestone 2: TypeScript MCP Server & Emitters', () => {
  it('generates, validates, compiles (tsc), and initializes a real MCP server from examples/typescript-project', async () => {
    const analyzed = await analyzeProject({
      projectRoot: path.resolve('examples/typescript-project'),
      ai: true,
      provider: 'mock',
      saveManifest: false,
    });

    const blueprintResult = buildToolBlueprints(analyzed.manifest);
    const project = emitTypeScriptMcpProject(blueprintResult, {
      directTargetPaths: {
        // Explicit target for one standalone function; leave formatCurrency unmapped to verify skipping
        [blueprintResult.blueprints.find((b) => b.toolName === 'calculate_compound_interest')!
          .sourceFunctionId]: './dummy-math.js',
      },
    });

    // Validation passes
    const validation = validateGeneratedMcpProject(project);
    expect(validation.errors).toEqual([]);
    expect(validation.valid).toBe(true);

    // Registered tools: 2 NestJS HTTP endpoints + 1 explicit direct_typescript
    expect(project.registeredTools.map((t) => t.toolName)).toContain(
      'users_controller_list_users',
    );
    expect(project.registeredTools.map((t) => t.toolName)).toContain(
      'users_controller_create_user',
    );
    expect(project.registeredTools.map((t) => t.toolName)).toContain(
      'calculate_compound_interest',
    );
    // Unsuitable/untyped format_currency is rejected by the approval gate (never registered)
    expect(blueprintResult.rejectedCount).toBeGreaterThanOrEqual(1);
    expect(
      project.registeredTools.some((t) => t.toolName === 'format_currency'),
    ).toBe(false);

    // .env.example never contains real secrets
    const envExample = project.files.find((f) => f.path === '.env.example')!.content;
    expect(envExample).toContain('CODEFORGE_API_BASE_URL=');
    expect(envExample).toContain('CODEFORGE_API_TOKEN=\n');

    // Write generated project to temp dir, link node_modules + @types, and compile with tsc
    const tmp = await createTempProject('codeforge-p4m2-build-');
    try {
      await writeGeneratedMcpProject(tmp.rootDir, project);
      const nmDir = path.join(tmp.rootDir, 'node_modules');
      await fs.mkdir(nmDir, { recursive: true });
      await fs.symlink(
        path.resolve('packages/mcp-generator/node_modules/@modelcontextprotocol'),
        path.join(nmDir, '@modelcontextprotocol'),
        'junction',
      );
      await fs.symlink(
        path.resolve('packages/mcp-generator/node_modules/ajv'),
        path.join(nmDir, 'ajv'),
        'junction',
      );
      await fs.symlink(
        path.resolve('node_modules/@types'),
        path.join(nmDir, '@types'),
        'junction',
      );

      const tscBin = path.resolve('node_modules/typescript/bin/tsc');
      try {
        await execFileAsync(process.execPath, [tscBin, '-p', path.join(tmp.rootDir, 'tsconfig.json')]);
      } catch (err) {
        const execErr = err as { stdout?: string; stderr?: string };
        throw new Error(`tsc failed:\n${execErr.stdout ?? ''}\n${execErr.stderr ?? ''}`);
      }

      // Verify compiled server.js initializes McpServer cleanly
      const serverMod = (await import(
        pathToFileURL(path.join(tmp.rootDir, 'dist/server.js')).href
      )) as {
        createCodeForgeMcpServer: () => unknown;
      };
      const server = serverMod.createCodeForgeMcpServer();
      expect(server).toBeDefined();

      // Verify compiled HttpAdapter handles timeouts, non-2xx, and redacts auth tokens
      const httpMod = (await import(
        pathToFileURL(path.join(tmp.rootDir, 'dist/adapters/http-adapter.js')).href
      )) as {
        HttpAdapter: new (cfg: { baseUrl: string; authToken?: string; timeoutMs?: number }) => {
          invoke(
            ep: { method: string; path: string; pathParameters: string[]; authRequired: boolean },
            args: Record<string, unknown>,
          ): Promise<string>;
        };
      };

      const secretToken = 'sk-secret-bearer-token-99999';
      const adapter = new httpMod.HttpAdapter({
        baseUrl: 'http://localhost:9999',
        authToken: secretToken,
        timeoutMs: 100,
      });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(`Unauthorized: ${secretToken}`, { status: 401 })),
      );

      await expect(
        adapter.invoke(
          { method: 'GET', path: '/users/:id', pathParameters: ['id'], authRequired: true },
          { id: 'u1' },
        ),
      ).rejects.toThrow(/HTTP 401.*\[REDACTED\]/);

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new DOMException('Timed out', 'TimeoutError');
        }),
      );
      await expect(
        adapter.invoke(
          { method: 'GET', path: '/users', pathParameters: [], authRequired: false },
          {},
        ),
      ).rejects.toThrow(/Timed out/i);

      // Verify compiled Ajv Draft 2020-12 input validator rejects invalid inputs
      const valMod = (await import(
        pathToFileURL(path.join(tmp.rootDir, 'dist/security/input-validator.js')).href
      )) as {
        compileInputValidator: (s: Record<string, unknown>) => {
          validate: (input: unknown) => { valid: boolean; errors?: string[] };
        };
      };
      const validator = valMod.compileInputValidator({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: { count: { type: 'integer' } },
        required: ['count'],
        additionalProperties: false,
      });
      expect(validator.validate({ count: 'not-an-int' }).valid).toBe(false);
      expect(validator.validate({ count: 5 }).valid).toBe(true);
    } finally {
      await tmp.cleanup();
    }
  });

  it('never registers critical or rejected tools and rejects invalid endpoints/schemas in validator', async () => {
    const tmp = await createTempProject('codeforge-p4m2-sec-');
    try {
      await tmp.writeFile(
        'src/sec.ts',
        `export function dangerousCmd(cmd: string): void { eval(cmd); }
function _privateFn(x: string): string { return x; }
`,
      );
      const scan = await scanProject({ projectRoot: tmp.rootDir, saveManifest: false });
      const diagBlueprints = buildToolBlueprints(scan.manifest, { includeRejected: true });

      const project = emitTypeScriptMcpProject(diagBlueprints);
      expect(project.registeredTools).toHaveLength(0);
      expect(project.skippedTools.length).toBeGreaterThanOrEqual(2);

      // Validator rejects missing endpoint on HTTP tool or invalid JSON Schema
      const badProject = {
        ...project,
        registeredTools: [
          {
            ...diagBlueprints.blueprints[0]!,
            approvalStatus: 'approved' as const,
            suitable: true,
            riskLevel: 'low' as const,
            adapterType: 'http' as const,
            endpoint: undefined,
            inputSchema: { type: 'object', properties: { a: { type: 'string' } } },
          },
        ],
      };
      const badValidation = validateGeneratedMcpProject(badProject);
      expect(badValidation.valid).toBe(false);
      expect(badValidation.errors.some((e) => e.includes('missing verified endpoint'))).toBe(true);
    } finally {
      await tmp.cleanup();
    }
  });
});
