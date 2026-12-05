#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { loadDotEnv } from './config/env-loader.js';

function readCliVersion(): string {
  try {
    const pkgRaw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: string };
    return typeof pkg.version === 'string' ? pkg.version : '0.1.0';
  } catch {
    return '0.1.0';
  }
}

interface LazyCommandEntry {
  description: string;
  register: (program: Command) => Promise<void>;
}

const COMMAND_LOADERS: Record<string, LazyCommandEntry> = {
  init: {
    description: 'Initialize CodeForge configuration in a project directory',
    register: async (p) => (await import('./commands/init.js')).registerInitCommand(p),
  },
  scan: {
    description: 'Scan a software project and generate .codeforge/manifest.json',
    register: async (p) => (await import('./commands/scan.js')).registerScanCommand(p),
  },
  info: {
    description: 'Display CodeForge project configuration and last scan summary',
    register: async (p) => (await import('./commands/info.js')).registerInfoCommand(p),
  },
  analyze: {
    description: 'Run code intelligence and optional AI semantic analysis on a project',
    register: async (p) => (await import('./commands/analyze.js')).registerAnalyzeCommand(p),
  },
  generate: {
    description: 'Generate a standalone TypeScript MCP server from a scanned project',
    register: async (p) => (await import('./commands/generate.js')).registerGenerateCommand(p),
  },
  test: {
    description: 'Validate and test a generated MCP server project',
    register: async (p) => (await import('./commands/test.js')).registerTestCommand(p),
  },
  serve: {
    description: 'Serve a generated MCP server over stdio',
    register: async (p) => (await import('./commands/serve.js')).registerServeCommand(p),
  },
  runtime: {
    description: 'Inspect or manage local MCP runtime health and configuration',
    register: async (p) => (await import('./commands/runtime.js')).registerRuntimeCommand(p),
  },
  model: {
    description: 'Inspect and configure AI providers and per-stage model settings',
    register: async (p) => (await import('./commands/model.js')).registerModelCommand(p),
  },
  config: {
    description: 'Inspect, update, or reset CodeForge configuration and credentials',
    register: async (p) => (await import('./commands/config.js')).registerConfigCommand(p),
  },
  update: {
    description: 'Update the CodeForge CLI installation',
    register: async (p) => (await import('./commands/lifecycle.js')).registerLifecycleCommands(p),
  },
  uninstall: {
    description: 'Uninstall CodeForge CLI global configuration',
    register: async (p) => (await import('./commands/lifecycle.js')).registerLifecycleCommands(p),
  },
  build: {
    description: 'Scan a codebase and generate an MCP server in one step',
    register: async (p) => (await import('./commands/build.js')).registerBuildCommand(p),
  },
  logs: {
    description: 'Display append-only scan and build session logs from .codeforge/ledger.jsonl',
    register: async (p) => (await import('./commands/logs.js')).registerLogsCommand(p),
  },
};

function resolveTargetCommand(argv: string[]): string | undefined {
  const args = argv.slice(2);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg.startsWith('-')) continue;
    if (arg === 'help') {
      const next = args[i + 1];
      return next && !next.startsWith('-') ? next : undefined;
    }
    return arg;
  }
  return undefined;
}

async function main(): Promise<void> {
  loadDotEnv();

  const program = new Command();
  program
    .name('codeforge')
    .description('CodeForge - Code intelligence, MCP server generation, testing, and runtime CLI')
    .version(readCliVersion());

  const targetCommand = resolveTargetCommand(process.argv);
  const loader = targetCommand ? COMMAND_LOADERS[targetCommand] : undefined;

  if (loader) {
    await loader.register(program);
  } else {
    for (const [name, entry] of Object.entries(COMMAND_LOADERS)) {
      program.command(name).description(entry.description);
    }
  }

  await program.parseAsync(process.argv);
}

main().catch(async (err) => {
  const rawMessage = err instanceof Error ? err.message : String(err);
  try {
    const { redactRuntimeText } = await import('@codeforge/runtime');
    console.error(redactRuntimeText(rawMessage));
  } catch {
    console.error(rawMessage);
  }
  process.exit(1);
});
