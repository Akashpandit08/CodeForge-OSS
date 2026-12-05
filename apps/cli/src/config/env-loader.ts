import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Loads variables from a `.env` file in `cwd` into `env` without overwriting
 * variables that are already defined in the environment.
 */
export function loadDotEnv(
  cwd: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): number {
  const envPath = path.join(cwd, '.env');
  if (!existsSync(envPath)) {
    return 0;
  }

  let raw: string;
  try {
    raw = readFileSync(envPath, 'utf8');
  } catch {
    return 0;
  }

  let loaded = 0;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const normalized = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = normalized.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (env[key] !== undefined) continue;

    let value = normalized.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    } else {
      const commentIdx = value.indexOf(' #');
      if (commentIdx >= 0) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    env[key] = value;
    loaded += 1;
  }

  return loaded;
}
