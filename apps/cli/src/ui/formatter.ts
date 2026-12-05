import path from 'node:path';
import type {
  GenerateMcpProjectResult,
  ProjectInfoSummary,
  ScanProjectResult,
} from '@codeforge/core';
import { buildMcpClientConfigSnippets } from '@codeforge/mcp-generator';
import { redactRuntimeText } from '@codeforge/runtime';

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;

const c = {
  bold: (s: string) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s: string) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s: string) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s: string) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s: string) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
  cyan: (s: string) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
};

export function printSuccess(message: string): void {
  console.log(`${c.green('✓')} ${message}`);
}

export function printWarning(message: string): void {
  console.warn(`${c.yellow('!')} ${redactRuntimeText(message)}`);
}

export function printError(message: string): void {
  console.error(`${c.red('✗')} ${redactRuntimeText(message)}`);
}

export function createProgressReporter(enabled: boolean) {
  let lastLineLength = 0;

  return {
    update(message: string): void {
      if (!enabled || !process.stderr.isTTY) return;
      const padded = message.padEnd(lastLineLength, ' ');
      lastLineLength = message.length;
      process.stderr.write(`\r${c.dim(padded)}`);
    },
    clear(): void {
      if (!enabled || !process.stderr.isTTY || lastLineLength === 0) return;
      process.stderr.write(`\r${' '.repeat(lastLineLength)}\r`);
      lastLineLength = 0;
    },
  };
}

export function formatScanSummary(result: ScanProjectResult, verbose: boolean): string {
  const { manifest, manifestPath, warnings, skippedFiles } = result;
  const { project, statistics, scanMetadata } = manifest;

  const lines: string[] = [
    '',
    c.bold(`CodeForge Scan Summary — ${project.name}`),
    c.dim('─'.repeat(50)),
    `Languages:       ${project.languages.length > 0 ? project.languages.join(', ') : 'none'}`,
    `Frameworks:      ${
      project.frameworks.length > 0
        ? project.frameworks
            .map((f) => `${f.name} (${Math.round(f.confidence * 100)}%)`)
            .join(', ')
        : 'none'
    }`,
    `Files scanned:   ${statistics.filesScanned} (${statistics.linesOfCode} lines)`,
    `Functions:       ${statistics.functionsFound}`,
    `Classes:         ${statistics.classesFound}`,
    `API endpoints:   ${statistics.endpointsFound}`,
    `Imports:         ${statistics.importsFound}`,
    `MCP candidates:  ${c.cyan(String(statistics.mcpCandidatesFound))}`,
    ...(manifest.intelligence
      ? [
          `Relationships:   ${manifest.intelligence.summary.totalRelationships} calls, ${manifest.intelligence.summary.circularDependencyCount} cycle(s)`,
          `DB interactions: ${manifest.intelligence.summary.databaseInteractionCount}`,
          `Tool candidates: ${c.cyan(String(manifest.intelligence.summary.suitableCandidatesCount))} suitable, ${manifest.intelligence.summary.unsafeFunctionsCount} unsafe`,
        ]
      : []),
    ...(manifest.aiAnalysis
      ? [
          `AI enrichment:   ${manifest.aiAnalysis.provider} (${manifest.aiAnalysis.model}) — ${manifest.aiAnalysis.tools.length} tool specs (${manifest.aiAnalysis.stats.cachedCount} cached)`,
        ]
      : []),
    `Duration:        ${scanMetadata.durationMs}ms`,
  ];

  if (manifestPath) {
    lines.push(`Manifest saved:  ${manifestPath}`);
  }

  if (statistics.filesFailed > 0) {
    lines.push(c.yellow(`Files w/ errors: ${statistics.filesFailed}`));
  }

  if (verbose) {
    if (project.frameworks.length > 0) {
      lines.push('', c.bold('Framework Evidence:'));
      for (const fw of project.frameworks) {
        lines.push(`  • ${fw.name} (${Math.round(fw.confidence * 100)}%): ${fw.evidence.join('; ')}`);
      }
    }
    if (skippedFiles.length > 0) {
      lines.push('', c.bold(`Skipped Files (${skippedFiles.length}):`));
      for (const skip of skippedFiles.slice(0, 20)) {
        lines.push(`  • ${skip.relativePath} [${skip.reason}]`);
      }
    }
    if (warnings.length > 0) {
      lines.push('', c.bold(`Warnings (${warnings.length}):`));
      for (const w of warnings.slice(0, 20)) {
        lines.push(`  • ${w}`);
      }
    }
  }

  lines.push('');
  return lines.join('\n');
}

export function formatProjectInfo(info: ProjectInfoSummary): string {
  const lines: string[] = [
    '',
    c.bold(`CodeForge Project Info — ${info.projectName}`),
    c.dim('─'.repeat(50)),
    `Initialized:     ${info.initialized ? c.green('yes') : c.yellow('no (run `codeforge init`)')}`,
    `Root:            ${info.projectRoot}`,
    `Languages:       ${info.languages.length > 0 ? info.languages.join(', ') : 'none'}`,
    `Frameworks:      ${info.frameworks.length > 0 ? info.frameworks.join(', ') : 'none'}`,
    `Files:           ${info.filesCount}`,
    `Functions:       ${info.functionsCount}`,
    `Classes:         ${info.classesCount}`,
    `API endpoints:   ${info.endpointsCount}`,
    `MCP candidates:  ${info.mcpCandidatesCount}`,
    `Last scan:       ${info.lastScanStatus}${info.lastScanAt ? ` (${info.lastScanAt})` : ''}`,
    '',
  ];
  return lines.join('\n');
}

export function formatGenerationReport(result: GenerateMcpProjectResult): string {
  const lines: string[] = [
    '',
    c.bold('CodeForge MCP Generation Report'),
    c.dim('─'.repeat(50)),
    `Source project:       ${result.sourceRoot}`,
    `Output directory:     ${result.outputDir}`,
    `Transport:            ${result.transport}`,
    `Languages:            ${result.languages.length > 0 ? result.languages.join(', ') : 'none'}`,
    `Frameworks:           ${result.frameworks.length > 0 ? result.frameworks.join(', ') : 'none'}`,
    `Functions analyzed:   ${result.functionsAnalyzed}`,
    `Endpoints detected:   ${result.endpointsDetected}`,
    `Total candidates:     ${result.totalCandidates}`,
    `Approved tools:       ${c.green(String(result.approvedToolsCount))}`,
    `Rejected tools:       ${result.rejectedToolsCount}`,
    `High-risk excluded:   ${result.highRiskExcludedCount}`,
    `Unsupported adapters: ${result.unsupportedAdapterCount}`,
    `Registered tools:     ${
      result.registeredToolNames.length > 0 ? result.registeredToolNames.join(', ') : 'none'
    }`,
    `Files written:        ${result.writtenFiles.length}`,
  ];

  if (result.warnings.length > 0) {
    lines.push('', c.bold(`Warnings (${result.warnings.length}):`));
    for (const w of result.warnings.slice(0, 15)) {
      lines.push(`  • ${w}`);
    }
  }

  const serverName = path.basename(result.outputDir) || 'codeforge-mcp-server';
  const entrypointPath = path.join(result.outputDir, 'dist', 'server.js');
  const snippets = buildMcpClientConfigSnippets({
    serverName,
    entrypointPath,
    includeHttpEnv: true,
    includeAuthPlaceholder: true,
  });

  lines.push(
    '',
    c.bold('MCP Client Configuration (Local Stdio — Claude Desktop / Cursor):'),
    c.dim('Build first with `npm install && npm run build`, then add to claude_desktop_config.json or .cursor/mcp.json:'),
    snippets.claudeDesktopJson,
    '',
    c.dim('Note: Replace CODEFORGE_API_BASE_URL / ${CODEFORGE_API_TOKEN} with your environment values.'),
    c.dim('For hosted HTTP mode (`codeforge serve --mode hosted`), use a URL-based entry instead of stdio.'),
    '',
    c.dim('Security Note: Generated servers validate inputs with Ajv Draft 2020-12 and'),
    c.dim('apply best-effort output redaction. Subprocesses are NOT security sandboxes.'),
    '',
  );

  return lines.join('\n');
}
