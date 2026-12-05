import type { ToolBlueprint, ToolBlueprintBuildResult } from '../types.js';
import type {
  EmitProjectOptions,
  GeneratedFile,
  GeneratedMcpProject,
  SkippedToolEmission,
} from './emitter-types.js';
import { emitDirectTypeScriptAdapter } from './direct-adapter-emitter.js';
import { emitHttpAdapter } from './http-adapter-emitter.js';
import { emitPythonBridgeAdapter, emitPythonBridgeScript } from './python-emitter.js';
import {
  emitInputValidator,
  emitOutputSanitizer,
  emitRuntimeSecurityMiddleware,
} from './security-emitter.js';

function toSafePackageName(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${clean || 'codeforge'}-mcp-server`;
}

export interface McpClientConfigSnippets {
  serverName: string;
  entrypointPath: string;
  claudeDesktopJson: string;
  cursorStdioJson: string;
  hostedHttpJson: string;
}

export function buildMcpClientConfigSnippets(options: {
  serverName: string;
  entrypointPath?: string;
  includeHttpEnv?: boolean;
  includeAuthPlaceholder?: boolean;
}): McpClientConfigSnippets {
  const serverName = options.serverName || 'codeforge-mcp-server';
  const entrypointPath =
    options.entrypointPath ?? '<ABSOLUTE_PATH_TO_SERVER>/dist/server.js';

  const env: Record<string, string> = {};
  if (options.includeHttpEnv !== false) {
    env.CODEFORGE_API_BASE_URL = 'http://localhost:3000';
  }
  if (options.includeAuthPlaceholder) {
    env.CODEFORGE_API_TOKEN = '${CODEFORGE_API_TOKEN}';
  }

  const stdioConfig = {
    mcpServers: {
      [serverName]: {
        command: 'node',
        args: [entrypointPath],
        ...(Object.keys(env).length > 0 ? { env } : {}),
      },
    },
  };

  const hostedHttpConfig = {
    mcpServers: {
      [serverName]: {
        url: 'https://your-codeforge-host.example.com/mcp',
        headers: {
          Authorization: 'Bearer ${CODEFORGE_MCP_TOKEN}',
        },
      },
    },
  };

  return {
    serverName,
    entrypointPath,
    claudeDesktopJson: JSON.stringify(stdioConfig, null, 2),
    cursorStdioJson: JSON.stringify(stdioConfig, null, 2),
    hostedHttpJson: JSON.stringify(hostedHttpConfig, null, 2),
  };
}

function emitToolsModule(
  tools: ToolBlueprint[],
  directTargetPaths: Record<string, string>,
  pythonTargetModules: Record<string, string>,
  allowHighRisk: boolean,
): string {
  const hasPythonTools = tools.some((t) => t.adapterType === 'python_subprocess');
  const serializedSpecs = tools.map((bp) => ({
    toolId: bp.toolId,
    toolName: bp.toolName,
    description: bp.shortDescription,
    inputSchema: bp.inputSchema,
    sourceFunctionId: bp.sourceFunctionId,
    functionName: bp.endpoint?.handlerName ?? bp.toolName,
    adapterType: bp.adapterType,
    targetModulePath:
      bp.adapterType === 'python_subprocess'
        ? (pythonTargetModules[bp.sourceFunctionId] ?? pythonTargetModules[bp.sourceFilePath])
        : (directTargetPaths[bp.sourceFunctionId] ?? directTargetPaths[bp.sourceFilePath]),
    endpoint: bp.endpoint
      ? {
          method: bp.endpoint.method,
          path: bp.endpoint.path,
          pathParameters: bp.endpoint.parameters,
          ...(bp.endpoint.queryParameters?.length ? { queryParameters: bp.endpoint.queryParameters } : {}),
          ...(bp.endpoint.headerParameters?.length ? { headerParameters: bp.endpoint.headerParameters } : {}),
          ...(bp.endpoint.staticHeaders && Object.keys(bp.endpoint.staticHeaders).length > 0
            ? { staticHeaders: bp.endpoint.staticHeaders }
            : {}),
          ...(bp.endpoint.contentType ? { contentType: bp.endpoint.contentType } : {}),
          ...(bp.endpoint.timeoutMs ? { timeoutMs: bp.endpoint.timeoutMs } : {}),
          authRequired: bp.authRequired,
        }
      : undefined,
    authRequired: bp.authRequired,
    riskLevel: bp.riskLevel,
    suitable: bp.suitable,
    approvalStatus: bp.approvalStatus,
    annotations: {
      readOnlyHint: bp.sideEffects.length === 0,
      destructiveHint: bp.riskLevel === 'high',
      openWorldHint: bp.adapterType === 'http',
    },
  }));

  return `import type { McpServer } from '@modelcontextprotocol/server';
import { DirectTypeScriptAdapter } from './adapters/direct-typescript-adapter.js';
import { HttpAdapter, type HttpEndpointDescriptor } from './adapters/http-adapter.js';
${hasPythonTools ? "import { PythonBridgeAdapter } from './adapters/python-bridge-adapter.js';\n" : ''}import { compileInputValidator, createStandardJsonSchema } from './security/input-validator.js';
import { executeWithSecurityMiddleware } from './security/runtime-middleware.js';

export interface GeneratedToolSpec {
  toolId: string;
  toolName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  sourceFunctionId: string;
  functionName: string;
  adapterType: 'http' | 'direct_typescript' | 'python_subprocess';
  targetModulePath?: string;
  endpoint?: HttpEndpointDescriptor;
  authRequired: boolean;
  riskLevel: string;
  suitable: boolean;
  approvalStatus: string;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    openWorldHint: boolean;
  };
}

export const ALLOW_HIGH_RISK_AT_RUNTIME = ${allowHighRisk ? 'true' : 'false'};

export const GENERATED_TOOLS: GeneratedToolSpec[] = ${JSON.stringify(serializedSpecs, null, 2)};

export function isRuntimeApprovedTool(tool: GeneratedToolSpec): boolean {
  if (!tool.suitable) return false;
  if (tool.riskLevel === 'critical' || tool.riskLevel === 'unknown') return false;
  if (tool.approvalStatus === 'approved') return true;
  if (tool.approvalStatus === 'approved_high_risk' && ALLOW_HIGH_RISK_AT_RUNTIME) return true;
  return false;
}

export interface RegisterToolsDependencies {
  httpAdapter?: HttpAdapter;
  directAdapter?: DirectTypeScriptAdapter;
${hasPythonTools ? '  pythonAdapter?: PythonBridgeAdapter;\n' : ''}}

export function registerApprovedTools(
  server: McpServer,
  deps: RegisterToolsDependencies = {},
): string[] {
  const httpAdapter = deps.httpAdapter ?? new HttpAdapter();
  const directAdapter = deps.directAdapter ?? new DirectTypeScriptAdapter();
${hasPythonTools ? '  const pythonAdapter = deps.pythonAdapter ?? new PythonBridgeAdapter();\n' : ''}  const registered: string[] = [];

  for (const tool of GENERATED_TOOLS) {
    if (!isRuntimeApprovedTool(tool)) {
      continue;
    }

    const validator = compileInputValidator(tool.inputSchema);
    const standardSchema = createStandardJsonSchema(tool.inputSchema);

    server.registerTool(
      tool.toolName,
      {
        description: tool.description,
        inputSchema: standardSchema,
        annotations: tool.annotations,
      },
      async (rawArgs) => {
        return executeWithSecurityMiddleware(
          {
            toolName: tool.toolName,
            adapterType: tool.adapterType,
            riskLevel: tool.riskLevel,
            authRequired: tool.authRequired,
            isApproved: isRuntimeApprovedTool(tool),
          },
          () => validator.validate(rawArgs),
          async (validatedArgs) => {
            if (tool.adapterType === 'http') {
              if (!tool.endpoint) {
                throw new Error('Missing verified HTTP endpoint descriptor.');
              }
              return httpAdapter.invoke(tool.endpoint, validatedArgs);
            }

            if (tool.adapterType === 'direct_typescript') {
              if (!tool.targetModulePath) {
                throw new Error('Missing explicit direct target module path.');
              }
              return directAdapter.invoke(
                {
                  functionId: tool.sourceFunctionId,
                  functionName: tool.functionName,
                  targetModulePath: tool.targetModulePath,
                },
                validatedArgs,
              );
            }

${
  hasPythonTools
    ? `            if (tool.adapterType === 'python_subprocess') {
              if (!tool.targetModulePath) {
                throw new Error('Missing explicit Python target module path.');
              }
              return pythonAdapter.invoke(
                {
                  functionId: tool.sourceFunctionId,
                  modulePath: tool.targetModulePath,
                  functionName: tool.functionName,
                },
                validatedArgs,
              );
            }\n`
    : ''
}
            throw new Error('Unsupported adapter type.');
          },
        );
      },
    );

    registered.push(tool.toolName);
  }

  return registered;
}
`;
}

function emitServerModule(packageName: string, version: string): string {
  return `import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { registerApprovedTools, type RegisterToolsDependencies } from './tools.js';

export function createCodeForgeMcpServer(deps: RegisterToolsDependencies = {}): McpServer {
  const server = new McpServer(
    {
      name: ${JSON.stringify(packageName)},
      version: ${JSON.stringify(version)},
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  registerApprovedTools(server, deps);
  return server;
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('server.js');

if (isMain) {
  serveStdio(() => createCodeForgeMcpServer(), {
    onerror: (err) => {
      console.error('[codeforge-mcp-server]', err.message);
    },
  });
}
`;
}

export function emitTypeScriptMcpProject(
  buildResult: ToolBlueprintBuildResult,
  options: EmitProjectOptions = {},
): GeneratedMcpProject {
  const projectName = options.projectName ?? buildResult.projectName;
  const pkgName = toSafePackageName(projectName);
  const serverVersion = options.serverVersion ?? '0.1.0';
  const allowHighRisk = Boolean(options.allowHighRisk);
  const directTargetPaths = options.directTargetPaths ?? {};
  const pythonTargetModules = options.pythonTargetModules ?? {};

  const registeredTools: ToolBlueprint[] = [];
  const skippedTools: SkippedToolEmission[] = [];
  const warnings: string[] = [...buildResult.warnings];

  for (const bp of buildResult.blueprints) {
    if (bp.approvalStatus === 'rejected' || !bp.suitable || bp.riskLevel === 'critical' || bp.riskLevel === 'unknown') {
      skippedTools.push({
        toolName: bp.toolName,
        sourceFunctionId: bp.sourceFunctionId,
        reason: `Blocked by approval gate (${bp.approvalStatus}, risk=${bp.riskLevel})`,
      });
      continue;
    }

    if (bp.approvalStatus === 'approved_high_risk' && !allowHighRisk) {
      skippedTools.push({
        toolName: bp.toolName,
        sourceFunctionId: bp.sourceFunctionId,
        reason: 'High-risk tool excluded (allowHighRisk=false)',
      });
      continue;
    }

    if (bp.adapterType === 'http') {
      if (bp.endpoint?.isWebhookReceiver) {
        skippedTools.push({
          toolName: bp.toolName,
          sourceFunctionId: bp.sourceFunctionId,
          reason: 'Incoming webhook receiver excluded from AI-callable tools by default',
        });
        continue;
      }
      if (!bp.endpoint || !bp.endpoint.path || !bp.endpoint.method) {
        skippedTools.push({
          toolName: bp.toolName,
          sourceFunctionId: bp.sourceFunctionId,
          reason: 'HTTP adapter selected but verified endpoint metadata is incomplete',
        });
        continue;
      }
      registeredTools.push(bp);
    } else if (bp.adapterType === 'direct_typescript') {
      const explicitTarget =
        directTargetPaths[bp.sourceFunctionId] ?? directTargetPaths[bp.sourceFilePath];
      if (!explicitTarget) {
        skippedTools.push({
          toolName: bp.toolName,
          sourceFunctionId: bp.sourceFunctionId,
          reason:
            'No explicit target module path provided in directTargetPaths; skipping rather than guessing import',
        });
        warnings.push(
          `Skipped direct_typescript tool "${bp.toolName}": provide explicit directTargetPaths entry to enable invocation`,
        );
        continue;
      }
      registeredTools.push(bp);
    } else if (bp.adapterType === 'python_subprocess') {
      const explicitModule =
        pythonTargetModules[bp.sourceFunctionId] ?? pythonTargetModules[bp.sourceFilePath];
      if (!explicitModule || !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(explicitModule)) {
        skippedTools.push({
          toolName: bp.toolName,
          sourceFunctionId: bp.sourceFunctionId,
          reason:
            'No explicit valid Python module path provided in pythonTargetModules; skipping rather than guessing',
        });
        warnings.push(
          `Skipped python_subprocess tool "${bp.toolName}": provide explicit pythonTargetModules entry to enable invocation`,
        );
        continue;
      }
      registeredTools.push(bp);
    } else {
      skippedTools.push({
        toolName: bp.toolName,
        sourceFunctionId: bp.sourceFunctionId,
        reason: `Adapter "${bp.adapterType}" is not supported by TypeScript MCP emitter`,
      });
    }
  }

  const files: GeneratedFile[] = [
    {
      path: 'package.json',
      content: `${JSON.stringify(
        {
          name: pkgName,
          version: serverVersion,
          private: true,
          type: 'module',
          main: './dist/server.js',
          scripts: {
            build: 'tsc',
            start: 'node dist/server.js',
          },
          dependencies: {
            '@modelcontextprotocol/server': '2.4.0',
            ajv: '8.20.0',
          },
          devDependencies: {
            '@types/node': '^22.13.10',
            typescript: '^5.8.2',
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: 'tsconfig.json',
      content: `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            outDir: './dist',
            rootDir: './src',
            strict: true,
            esModuleInterop: true,
            skipLibCheck: true,
          },
          include: ['src/**/*.ts'],
        },
        null,
        2,
      )}\n`,
    },
    {
      path: 'src/security/input-validator.ts',
      content: emitInputValidator(),
    },
    {
      path: 'src/security/output-sanitizer.ts',
      content: emitOutputSanitizer(),
    },
    {
      path: 'src/security/runtime-middleware.ts',
      content: emitRuntimeSecurityMiddleware(),
    },
    {
      path: 'src/adapters/http-adapter.ts',
      content: emitHttpAdapter(),
    },
    {
      path: 'src/adapters/direct-typescript-adapter.ts',
      content: emitDirectTypeScriptAdapter(),
    },
    ...(registeredTools.some((t) => t.adapterType === 'python_subprocess')
      ? [
          {
            path: 'src/adapters/python-bridge-adapter.ts',
            content: emitPythonBridgeAdapter(),
          },
          {
            path: 'python/codeforge_bridge.py',
            content: emitPythonBridgeScript(),
          },
        ]
      : []),
    {
      path: 'src/tools.ts',
      content: emitToolsModule(
        registeredTools,
        directTargetPaths,
        pythonTargetModules,
        allowHighRisk,
      ),
    },
    {
      path: 'src/server.ts',
      content: emitServerModule(pkgName, serverVersion),
    },
    {
      path: '.env.example',
      content: [
        '# Base URL of the running customer API for HTTP-adapted tools',
        'CODEFORGE_API_BASE_URL=http://localhost:3000',
        '',
        '# Optional Bearer token for authenticated endpoints (never commit real secrets)',
        'CODEFORGE_API_TOKEN=',
        '',
        '# HTTP adapter request timeout in milliseconds',
        'CODEFORGE_HTTP_TIMEOUT_MS=10000',
        '',
        '# Python bridge configuration (for python_subprocess tools)',
        'CODEFORGE_PYTHON_BIN=python3',
        'CODEFORGE_PYTHON_WORKDIR=.',
        'CODEFORGE_PYTHON_TIMEOUT_MS=10000',
        '',
        '# Runtime authorization enforcement',
        'CODEFORGE_REQUIRE_AUTH=false',
        'CODEFORGE_MCP_AUTH_TOKEN=',
        '',
      ].join('\n'),
    },
    {
      path: 'README.md',
      content: (() => {
        const snippets = buildMcpClientConfigSnippets({
          serverName: pkgName,
          includeHttpEnv: registeredTools.some((t) => t.adapterType === 'http'),
          includeAuthPlaceholder: registeredTools.some((t) => t.authRequired),
        });
        return [
          `# ${pkgName}`,
          '',
          `Generated by CodeForge MCP Generator from \`${projectName}\`.`,
          '',
          '## Registered Tools',
          '',
          ...(registeredTools.length > 0
            ? registeredTools.map(
                (t) =>
                  `- \`${t.toolName}\` (${t.adapterType}, risk: ${t.riskLevel}) — ${t.shortDescription}`,
              )
            : ['- No approved tools registered.']),
          '',
          '## Build & Run (Local Stdio)',
          '',
          '```bash',
          'npm install',
          'npm run build',
          'npm start',
          '```',
          '',
          '## MCP Client Configuration (Local Stdio)',
          '',
          'Replace `<ABSOLUTE_PATH_TO_SERVER>/dist/server.js` with the absolute path to your built `dist/server.js`:',
          '- **macOS / Linux**: `/path/to/your-mcp-server/dist/server.js`',
          '- **Windows**: `C:\\\\path\\\\to\\\\your-mcp-server\\\\dist\\\\server.js` (escaped backslashes or forward slashes in JSON)',
          '',
          'Set environment variables before launching or inside the `env` block (never commit real tokens):',
          '- `CODEFORGE_API_BASE_URL`: Base URL of your running API (for HTTP-adapted tools).',
          '- `CODEFORGE_API_TOKEN`: Bearer token placeholder (`${CODEFORGE_API_TOKEN}`) if endpoints require auth.',
          '',
          '### Claude Desktop (`claude_desktop_config.json`)',
          '',
          '```json',
          snippets.claudeDesktopJson,
          '```',
          '',
          '### Cursor (`.cursor/mcp.json`)',
          '',
          '```json',
          snippets.cursorStdioJson,
          '```',
          '',
          '## Hosted HTTP Mode (`codeforge serve --mode hosted`)',
          '',
          'If you serve this MCP server via CodeForge Hosted Runtime instead of local `stdio`, configure a remote URL entry:',
          '',
          '```json',
          snippets.hostedHttpJson,
          '```',
          '',
        ].join('\n');
      })(),
    },
  ];

  return {
    projectName: pkgName,
    files,
    registeredTools,
    skippedTools,
    warnings,
  };
}
