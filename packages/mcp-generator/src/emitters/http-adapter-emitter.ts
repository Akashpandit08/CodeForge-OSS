export function emitHttpAdapter(): string {
  return `import { sanitizeOutputText } from '../security/output-sanitizer.js';

export interface HttpEndpointDescriptor {
  method: string;
  path: string;
  pathParameters: string[];
  queryParameters?: string[];
  headerParameters?: string[];
  staticHeaders?: Record<string, string>;
  contentType?: string;
  timeoutMs?: number;
  isIdempotent?: boolean;
  authRequired: boolean;
}

export interface HttpAdapterConfig {
  baseUrl?: string;
  authToken?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

function normalizePathPlaceholders(rawPath: string): string {
  return rawPath.replace(/%7[bB]([A-Za-z0-9_.-]+)%7[dD]/g, '{$1}');
}

function deduplicateBasePath(baseUrl: string, routePath: string): string {
  const cleanRoute = routePath.startsWith('/') ? routePath : \`/\${routePath}\`;
  try {
    const basePathname = new URL(baseUrl).pathname.replace(/\\/+$/, '');
    if (basePathname && basePathname !== '/') {
      if (cleanRoute === basePathname) return '/';
      if (cleanRoute.startsWith(\`\${basePathname}/\`)) {
        return cleanRoute.slice(basePathname.length);
      }
    }
  } catch {
    // ignore URL parse error; handled later
  }
  return cleanRoute;
}

function appendQueryValue(searchParams: URLSearchParams, key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item !== undefined && item !== null) {
        searchParams.append(key, typeof item === 'object' ? JSON.stringify(item) : String(item));
      }
    }
    return;
  }
  if (typeof value === 'object') {
    searchParams.set(key, JSON.stringify(value));
    return;
  }
  searchParams.set(key, String(value));
}

function classifyHttpFailure(status: number, method: string, path: string, safeBody: string): string {
  if (status === 400) return \`HTTP 400 Invalid request on \${method} \${path}: \${safeBody}\`;
  if (status === 401) return \`HTTP 401 Unauthorized on \${method} \${path}: missing or expired credentials. \${safeBody}\`;
  if (status === 403) return \`HTTP 403 Forbidden on \${method} \${path}: insufficient permissions. \${safeBody}\`;
  if (status === 404) return \`HTTP 404 Not found on \${method} \${path}: \${safeBody}\`;
  if (status === 409) return \`HTTP 409 Conflict on \${method} \${path}: \${safeBody}\`;
  if (status === 422) return \`HTTP 422 Validation failed on \${method} \${path}: \${safeBody}\`;
  if (status === 429) return \`HTTP 429 Rate limit exceeded on \${method} \${path}: \${safeBody}\`;
  return \`HTTP \${status} from \${method} \${path}: \${safeBody}\`;
}

export class HttpAdapter {
  private readonly baseUrl: string;
  private readonly authToken?: string;
  private readonly timeoutMs: number;
  private readonly env: Record<string, string | undefined>;

  constructor(config: HttpAdapterConfig = {}) {
    this.env = config.env ?? process.env;
    this.baseUrl = (config.baseUrl ?? this.env.CODEFORGE_API_BASE_URL ?? '').replace(/\\/+$/, '');
    this.authToken = config.authToken ?? this.env.CODEFORGE_API_TOKEN;
    this.timeoutMs = config.timeoutMs ?? Number(this.env.CODEFORGE_HTTP_TIMEOUT_MS ?? 10_000);
  }

  async invoke(
    endpoint: HttpEndpointDescriptor,
    args: Record<string, unknown>,
  ): Promise<string> {
    if (!this.baseUrl) {
      throw new Error('CODEFORGE_API_BASE_URL is not configured for HTTP tool execution.');
    }
    if (!endpoint.path || !endpoint.method) {
      throw new Error('Verified endpoint method and path are required.');
    }
    if (endpoint.authRequired && !this.authToken) {
      throw new Error('Authentication required: CODEFORGE_API_TOKEN is not set.');
    }

    let resolvedPath = deduplicateBasePath(this.baseUrl, normalizePathPlaceholders(endpoint.path));
    const remainingArgs: Record<string, unknown> = { ...args };

    for (const param of endpoint.pathParameters) {
      const value = remainingArgs[param];
      if (value === undefined || value === null) {
        throw new Error(\`Missing required route parameter "\${param}"\`);
      }
      const encoded = encodeURIComponent(String(value));
      resolvedPath = resolvedPath
        .replace(\`:\${param}\`, encoded)
        .replace(\`{\${param}}\`, encoded);
      delete remainingArgs[param];
    }

    const url = new URL(\`\${this.baseUrl}\${resolvedPath.startsWith('/') ? '' : '/'}\${resolvedPath}\`);
    const method = endpoint.method.toUpperCase();
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    const secrets: string[] = [];
    if (this.authToken) {
      headers.Authorization = \`Bearer \${this.authToken}\`;
      secrets.push(this.authToken);
    }

    if (endpoint.staticHeaders) {
      for (const [hKey, hTemplate] of Object.entries(endpoint.staticHeaders)) {
        const resolvedHeader = hTemplate.replace(/\\$\\{([A-Za-z_][A-Za-z0-9_]*)\\}/g, (_m, varName: string) => {
          const val = this.env[varName];
          if (!val) {
            throw new Error(\`Missing required environment variable "\${varName}" for header "\${hKey}".\`);
          }
          secrets.push(val);
          return val;
        });
        headers[hKey] = resolvedHeader;
      }
    }

    for (const hParam of endpoint.headerParameters ?? []) {
      const val = remainingArgs[hParam];
      if (val !== undefined && val !== null) {
        headers[hParam] = String(val);
        delete remainingArgs[hParam];
      }
    }

    for (const qParam of endpoint.queryParameters ?? []) {
      const val = remainingArgs[qParam];
      if (val !== undefined && val !== null) {
        appendQueryValue(url.searchParams, qParam, val);
        delete remainingArgs[qParam];
      }
    }

    let body: string | undefined;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
      for (const [k, v] of Object.entries(remainingArgs)) {
        appendQueryValue(url.searchParams, k, v);
      }
    } else if (Object.keys(remainingArgs).length > 0) {
      const payload =
        Object.keys(remainingArgs).length === 1 &&
        remainingArgs.body &&
        typeof remainingArgs.body === 'object'
          ? remainingArgs.body
          : remainingArgs;
      const contentType = endpoint.contentType ?? 'application/json';
      if (contentType.includes('application/x-www-form-urlencoded')) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
          appendQueryValue(form, k, v);
        }
        body = form.toString();
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(payload);
      }
    }

    const effectiveTimeout = endpoint.timeoutMs ?? this.timeoutMs;
    const isIdempotent = endpoint.isIdempotent ?? (method === 'GET' || method === 'HEAD' || method === 'OPTIONS');
    const maxAttempts = isIdempotent ? 3 : 1;

    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetch(url.toString(), {
          method,
          headers,
          body,
          signal: AbortSignal.timeout(effectiveTimeout),
        });

        const rawText = await response.text();
        if (!response.ok) {
          const safeErr = sanitizeOutputText(rawText.slice(0, 500), secrets);
          const msg = classifyHttpFailure(response.status, method, resolvedPath, safeErr);
          if (isIdempotent && attempt < maxAttempts && (response.status === 429 || response.status >= 500)) {
            await new Promise((r) => setTimeout(r, 150 * attempt));
            continue;
          }
          throw new Error(msg);
        }

        return sanitizeOutputText(rawText, secrets);
      } catch (err) {
        const safeMsg = sanitizeOutputText(err instanceof Error ? err.message : String(err), secrets);
        lastError = new Error(safeMsg);
        if (isIdempotent && attempt < maxAttempts && !safeMsg.startsWith('HTTP 4')) {
          await new Promise((r) => setTimeout(r, 150 * attempt));
          continue;
        }
        throw lastError;
      }
    }

    throw lastError ?? new Error(\`Upstream request failed for \${method} \${resolvedPath}\`);
  }
}
`;
}
