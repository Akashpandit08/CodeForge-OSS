import type { CodeSignalInfo } from './types.js';

export type SignalClassification = Omit<
  CodeSignalInfo,
  'functionName' | 'className' | 'filePath' | 'line'
>;

const UNSAFE_CALLEES = new Set([
  'eval',
  'exec',
  'execsync',
  'execfile',
  'spawn',
  'spawnsync',
  'system',
  'popen',
]);

const UNSAFE_QUALIFIED = [
  'os.system',
  'os.popen',
  'subprocess.run',
  'subprocess.popen',
  'subprocess.call',
  'child_process.exec',
  'child_process.spawn',
  'pickle.loads',
  'vm.runinnewcontext',
  'vm.runinthiscontext',
];

const DB_METHODS = new Set([
  'findmany',
  'findunique',
  'findfirst',
  'findone',
  'findall',
  'findbyid',
  'create',
  'upsert',
  'save',
  'insert',
  'insert_one',
  'insert_many',
  'update_one',
  'delete_one',
  'query',
  'execute',
  'executemany',
  'fetchone',
  'fetchall',
  'scalar',
  'createquerybuilder',
  'select_from',
]);

const DB_RECEIVERS = [
  'prisma',
  'db',
  'database',
  'pool',
  'knex',
  'sequelize',
  'mongoose',
  'repository',
  'repo',
  'session',
  'cursor',
  'objects',
  'collection',
  'entitymanager',
  'sqlite3',
  'psycopg2',
  'asyncpg',
];

const AUTH_MARKERS = [
  'verifytoken',
  'jwt.verify',
  'jwt.decode',
  'checkpermission',
  'haspermission',
  'authorize',
  'authenticate',
  'requireauth',
  'require_auth',
  'get_current_user',
  'login_required',
  'useguards',
  'bcrypt.compare',
  'verify_password',
];

const NETWORK_MARKERS = ['fetch', 'axios', 'requests', 'httpx', 'urllib', 'got'];
const FS_WRITE_MARKERS = [
  'writefile',
  'writefilesync',
  'unlink',
  'unlinksync',
  'rm',
  'rmsync',
  'rmtree',
  'os.remove',
  'os.unlink',
];

export function classifyCallExpression(
  calleeName: string,
  receiver?: string,
): SignalClassification[] {
  const signals: SignalClassification[] = [];
  const lowerCallee = calleeName.toLowerCase();
  const lowerReceiver = receiver?.toLowerCase() ?? '';
  const qualified = lowerReceiver ? `${lowerReceiver}.${lowerCallee}` : lowerCallee;

  // 1. Unsafe execution patterns
  if (
    UNSAFE_CALLEES.has(lowerCallee) ||
    UNSAFE_QUALIFIED.some((q) => qualified.includes(q))
  ) {
    signals.push({
      kind: 'unsafe',
      pattern: qualified,
      detail: `Potentially unsafe dynamic/shell execution call (${qualified})`,
    });
  }

  // 2. Database interaction patterns
  const hasDbReceiver = DB_RECEIVERS.some((r) => lowerReceiver.includes(r));
  if (
    (hasDbReceiver && (DB_METHODS.has(lowerCallee) || lowerCallee.startsWith('find'))) ||
    qualified.includes('sqlite3.connect') ||
    qualified.includes('psycopg2.connect') ||
    qualified.includes('asyncpg.connect')
  ) {
    signals.push({
      kind: 'database',
      pattern: qualified,
      detail: `Database operation via ${qualified}`,
    });
  }

  // 3. Authentication & authorization patterns
  if (AUTH_MARKERS.some((m) => qualified.includes(m))) {
    signals.push({
      kind: 'auth',
      pattern: qualified,
      detail: `Authentication/authorization check (${qualified})`,
    });
  }

  // 4. Side effects (network & filesystem writes)
  if (
    lowerCallee === 'fetch' ||
    NETWORK_MARKERS.some((n) => lowerReceiver === n || lowerReceiver.endsWith(`.${n}`))
  ) {
    signals.push({
      kind: 'side_effect',
      pattern: qualified,
      detail: `External HTTP/network call (${qualified})`,
    });
  }

  if (
    FS_WRITE_MARKERS.some(
      (f) => lowerCallee === f || qualified === f || qualified.endsWith(`.${f}`),
    )
  ) {
    signals.push({
      kind: 'side_effect',
      pattern: qualified,
      detail: `Filesystem write/delete operation (${qualified})`,
    });
  }

  // 5. Business logic patterns
  if (
    lowerCallee === 'parse' ||
    lowerCallee === 'safeparse' ||
    lowerCallee.startsWith('validate')
  ) {
    signals.push({
      kind: 'business_logic',
      pattern: 'validation',
      detail: `Input validation via ${qualified}`,
    });
  } else if (
    lowerCallee.startsWith('calculate') ||
    lowerCallee.startsWith('compute')
  ) {
    signals.push({
      kind: 'business_logic',
      pattern: 'calculation',
      detail: `Domain calculation via ${qualified}`,
    });
  }

  return signals;
}

export function classifyDecorator(decoratorText: string): SignalClassification[] {
  const lower = decoratorText.toLowerCase();
  const signals: SignalClassification[] = [];

  if (
    lower.includes('useguards') ||
    lower.includes('auth') ||
    lower.includes('login_required') ||
    lower.includes('permission') ||
    lower.includes('roles')
  ) {
    signals.push({
      kind: 'auth',
      pattern: decoratorText,
      detail: `Auth/guard decorator (${decoratorText})`,
    });
  }

  return signals;
}
