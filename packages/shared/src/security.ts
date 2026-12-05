import { createHash } from 'node:crypto';
import path from 'node:path';

export const DEFAULT_IGNORED_DIRS: readonly string[] = [
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  'vendor',
  '.codeforge',
];

const SENSITIVE_EXACT_NAMES = new Set([
  '.env',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.htpasswd',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'credentials.json',
  'service-account.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.crt',
  '.cer',
  '.der',
  '.jks',
  '.keystore',
]);

export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

export function isPathInsideRoot(rootDir: string, targetPath: string): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

export function isSensitiveFile(filePath: string): boolean {
  const baseName = path.basename(filePath).toLowerCase();
  if (SENSITIVE_EXACT_NAMES.has(baseName)) {
    return true;
  }
  if (baseName.startsWith('.env.')) {
    // Allow .env.example or .env.template? Safer to exclude all .env.* except explicit templates?
    // Security rule: exclude .env, private keys, credentials and certificates.
    return baseName !== '.env.example' && baseName !== '.env.template';
  }
  const ext = path.extname(baseName);
  if (SENSITIVE_EXTENSIONS.has(ext)) {
    return true;
  }
  if (
    baseName.includes('secret') ||
    baseName.includes('credential') ||
    baseName.includes('private_key') ||
    baseName.includes('private-key')
  ) {
    return true;
  }
  return false;
}

export function isBinaryContent(buffer: Buffer): boolean {
  const sampleLength = Math.min(buffer.length, 8192);
  let nonPrintable = 0;
  for (let i = 0; i < sampleLength; i += 1) {
    const byte = buffer[i];
    if (byte === 0) {
      return true;
    }
    if (byte !== undefined && byte < 7) {
      nonPrintable += 1;
    }
  }
  return sampleLength > 0 && nonPrintable / sampleLength > 0.1;
}

export function createStableId(prefix: string, ...parts: string[]): string {
  const hash = createHash('sha256')
    .update(parts.map(normalizePath).join('::'))
    .digest('hex')
    .slice(0, 12);
  return `${prefix}_${hash}`;
}
