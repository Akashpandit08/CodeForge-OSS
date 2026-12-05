import readline from 'node:readline/promises';
import { stdin as defaultInput, stdout as defaultOutput } from 'node:process';
import type { GenerationCandidatePreview } from '@codeforge/core';

export function parseEndpointSelectionInput(
  raw: string,
  total: number,
): number[] | 'cancel' | 'invalid' {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'q' || trimmed === 'quit' || trimmed === 'cancel') {
    return 'cancel';
  }
  if (trimmed === 'all' || trimmed === '*') {
    return Array.from({ length: total }, (_, idx) => idx);
  }

  const indices = new Set<number>();
  for (const token of trimmed.split(',')) {
    const part = token.trim();
    if (!part) continue;
    const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1]!, 10);
      const end = Number.parseInt(rangeMatch[2]!, 10);
      if (start < 1 || end > total || start > end) {
        return 'invalid';
      }
      for (let i = start; i <= end; i += 1) {
        indices.add(i - 1);
      }
      continue;
    }
    if (/^\d+$/.test(part)) {
      const num = Number.parseInt(part, 10);
      if (num < 1 || num > total) {
        return 'invalid';
      }
      indices.add(num - 1);
      continue;
    }
    return 'invalid';
  }

  return [...indices].sort((a, b) => a - b);
}

export async function pickEndpointsInteractively(
  candidates: GenerationCandidatePreview[],
  io: {
    input?: NodeJS.ReadableStream;
    output?: NodeJS.WritableStream;
  } = {},
): Promise<GenerationCandidatePreview[] | null> {
  if (candidates.length === 0) {
    return [];
  }

  const input = io.input ?? defaultInput;
  const output = io.output ?? defaultOutput;
  const rl = readline.createInterface({ input, output });

  try {
    output.write(`\nDiscovered ${candidates.length} candidate endpoint(s)/tool(s):\n`);
    for (const [idx, c] of candidates.entries()) {
      const target = c.endpointLabel ? `[${c.endpointLabel}] (${c.sourceFilePath})` : `(${c.sourceFilePath})`;
      output.write(`  ${idx + 1}. ${c.toolName} ${target} [risk=${c.riskLevel}]\n`);
    }
    output.write('\n');

    const answer = await rl.question(
      'Select endpoints (e.g. "1,2", "1-3", "all", or "q" to cancel): ',
    );
    const parsed = parseEndpointSelectionInput(answer, candidates.length);
    if (parsed === 'cancel' || parsed === 'invalid') {
      return null;
    }
    return parsed.map((idx) => candidates[idx]!);
  } finally {
    rl.close();
  }
}
