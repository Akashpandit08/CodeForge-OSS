import type { FetchLike } from '@modelcontextprotocol/client';

export interface BaseMcpConnectConfig {
  allowedTools?: string[];
  defaultTimeoutMs?: number;
  maxConnectRetries?: number;
  connectRetryDelayMs?: number;
  clientInfo?: {
    name: string;
    version: string;
  };
}

export interface StreamableHttpConnectConfig extends BaseMcpConnectConfig {
  transport: 'streamable_http';
  url: string;
  headers?: Record<string, string>;
  fetch?: FetchLike;
}

export interface StdioConnectConfig extends BaseMcpConnectConfig {
  transport: 'stdio';
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export type McpClientConnectConfig = StreamableHttpConnectConfig | StdioConnectConfig;

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface CallToolOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

export interface McpToolCallResult {
  content: unknown[];
  structuredContent?: unknown;
  raw: unknown;
}
