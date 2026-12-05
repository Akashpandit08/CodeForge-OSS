import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { CODEFORGE_DIR } from './config.js';

export const LEDGER_FILE_NAME = 'ledger.jsonl';

export interface SessionLedgerEntry {
  timestamp: string;
  sessionId: string;
  command: 'scan' | 'generate' | 'build';
  phase: string;
  status: 'started' | 'completed' | 'paused' | 'failed';
  message?: string;
  metadata?: Record<string, unknown>;
}

export function getLedgerPath(projectRoot: string): string {
  return path.join(projectRoot, CODEFORGE_DIR, LEDGER_FILE_NAME);
}

export async function appendLedgerEntry(
  projectRoot: string,
  entry: Omit<SessionLedgerEntry, 'timestamp'> & { timestamp?: string },
): Promise<string> {
  const ledgerPath = getLedgerPath(projectRoot);
  if (!existsSync(projectRoot)) {
    return ledgerPath;
  }
  await fs.mkdir(path.dirname(ledgerPath), { recursive: true });
  const record: SessionLedgerEntry = {
    timestamp: entry.timestamp ?? new Date().toISOString(),
    sessionId: entry.sessionId,
    command: entry.command,
    phase: entry.phase,
    status: entry.status,
    ...(entry.message !== undefined ? { message: entry.message } : {}),
    ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
  };
  await fs.appendFile(ledgerPath, `${JSON.stringify(record)}\n`, 'utf8');
  return ledgerPath;
}

export async function readLedgerEntries(
  projectRoot: string,
  options: { limit?: number; sessionId?: string } = {},
): Promise<SessionLedgerEntry[]> {
  const ledgerPath = getLedgerPath(projectRoot);
  let raw: string;
  try {
    raw = await fs.readFile(ledgerPath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const entries: SessionLedgerEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as SessionLedgerEntry;
      if (parsed && typeof parsed === 'object' && typeof parsed.sessionId === 'string') {
        if (!options.sessionId || parsed.sessionId === options.sessionId) {
          entries.push(parsed);
        }
      }
    } catch {
      // Skip malformed lines in append-only ledger
    }
  }

  if (options.limit && options.limit > 0 && entries.length > options.limit) {
    return entries.slice(-options.limit);
  }
  return entries;
}
