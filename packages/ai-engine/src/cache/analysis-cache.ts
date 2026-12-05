import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AIProviderName } from '../types.js';

export const AnalysisCacheOptionsSchema = z.object({
  ttlMs: z.number().int().positive().default(24 * 60 * 60 * 1000),
  maxEntries: z.number().int().positive().max(10_000).default(500),
});

export type AnalysisCacheOptions = z.input<typeof AnalysisCacheOptionsSchema>;

export interface CacheKeyInput {
  sourceHash: string;
  contextVersion: string;
  provider: AIProviderName;
  model: string;
  analysisConfig: Record<string, unknown>;
}

const CacheEntrySchema = z.object({
  key: z.string().length(64),
  createdAt: z.number().int().nonnegative(),
  expiresAt: z.number().int().nonnegative(),
  value: z.unknown(),
});

const CacheFileSchema = z.object({
  version: z.literal('1.0'),
  entries: z.array(z.unknown()),
});

export interface CacheEntry<T> {
  key: string;
  createdAt: number;
  expiresAt: number;
  value: T;
}

export interface CacheStatistics {
  hits: number;
  misses: number;
  entries: number;
  evictions: number;
  expired: number;
  corrupted: number;
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

export function hashSourceContent(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function computeCacheKey(input: CacheKeyInput): string {
  const canonical = canonicalStringify({
    sourceHash: input.sourceHash,
    contextVersion: input.contextVersion,
    provider: input.provider,
    model: input.model,
    analysisConfig: input.analysisConfig,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export class AnalysisCache<T = unknown> {
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly store = new Map<string, CacheEntry<T>>();
  private hits = 0;
  private misses = 0;
  private evictions = 0;
  private expired = 0;
  private corrupted = 0;

  constructor(options: AnalysisCacheOptions = {}) {
    const resolved = AnalysisCacheOptionsSchema.parse(options);
    this.ttlMs = resolved.ttlMs;
    this.maxEntries = resolved.maxEntries;
  }

  get(key: string, nowMs = Date.now()): T | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses += 1;
      return undefined;
    }

    if (nowMs >= entry.expiresAt) {
      this.store.delete(key);
      this.expired += 1;
      this.misses += 1;
      return undefined;
    }

    // Refresh insertion order for LRU eviction
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits += 1;
    return entry.value;
  }

  set(key: string, value: T, nowMs = Date.now()): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
        this.evictions += 1;
      }
    }

    this.store.set(key, {
      key,
      createdAt: nowMs,
      expiresAt: nowMs + this.ttlMs,
      value,
    });
  }

  clear(): void {
    this.store.clear();
  }

  getStats(): CacheStatistics {
    return {
      hits: this.hits,
      misses: this.misses,
      entries: this.store.size,
      evictions: this.evictions,
      expired: this.expired,
      corrupted: this.corrupted,
    };
  }

  async loadFromFile(filePath: string, nowMs = Date.now()): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(filePath, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return;
      }
      this.corrupted += 1;
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch {
      this.corrupted += 1;
      return;
    }

    const fileParsed = CacheFileSchema.safeParse(parsedJson);
    if (!fileParsed.success) {
      this.corrupted += 1;
      return;
    }

    for (const rawEntry of fileParsed.data.entries) {
      const validEntry = CacheEntrySchema.safeParse(rawEntry);
      if (!validEntry.success) {
        this.corrupted += 1;
        continue;
      }
      if (nowMs >= validEntry.data.expiresAt) {
        this.expired += 1;
        continue;
      }
      this.set(validEntry.data.key, validEntry.data.value as T, validEntry.data.createdAt);
      // Preserve original expiresAt
      const stored = this.store.get(validEntry.data.key);
      if (stored) {
        stored.expiresAt = validEntry.data.expiresAt;
      }
    }
  }

  async saveToFile(filePath: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const payload = {
      version: '1.0' as const,
      entries: [...this.store.values()],
    };
    await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  }
}
