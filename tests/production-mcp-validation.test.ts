import { describe, expect, it } from 'vitest';
import {
  ApplicationCapabilitySchema,
  buildKnowledgeGraphExport,
  buildVariableMetadata,
  classifyWebhookEndpoint,
  discoverRelevantCapabilities,
  isValidEnvVarName,
  parseOpenApiDocument,
  runPreDeploymentValidation,
  toValidEnvVarName,
} from '@codeforge/hosting';
import { emitTypeScriptMcpProject, type ToolBlueprintBuildResult } from '@codeforge/mcp-generator';

describe('Production MCP Generation, Validation & Regression', () => {
  it('normalizes OpenAPI duplicate prefixes, encoded placeholders, headers, and webhook receivers', () => {
    const spec = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Test App API', version: '1.0.0' },
      servers: [{ url: 'https://api.example.com/api/v1' }],
      paths: {
        '/api/v1/users/%7Bid%7D': {
          get: {
            operationId: 'getUser',
            summary: 'Fetch user by ID',
            parameters: [{ in: 'header', name: 'x-tenant-id', required: true, schema: { type: 'string' } }],
          },
        },
        '/billing/refund': {
          post: {
            operationId: 'refundPayment',
            summary: 'Refund customer payment',
          },
        },
        '/webhooks/inbound': {
          post: {
            operationId: 'receiveWebhook',
            summary: 'Receive signed inbound webhook',
            parameters: [
              { in: 'header', name: 'x-hub-signature-256', required: true, schema: { type: 'string' } },
              { in: 'header', name: 'x-tenant-id', required: true, schema: { type: 'string' } },
            ],
          },
        },
      },
    });

    const parsed = parseOpenApiDocument(spec);
    expect(parsed.endpoints).toHaveLength(3);

    const getUser = parsed.endpoints.find((e) => e.operationId === 'getUser')!;
    expect(getUser.path).toBe('/users/{id}');
    expect(getUser.url).toBe('https://api.example.com/api/v1/users/{id}');
    expect(getUser.parameters.some((p) => p.in === 'path' && p.name === 'id')).toBe(true);

    const refund = parsed.endpoints.find((e) => e.operationId === 'refundPayment')!;
    expect(refund.riskLevel).toBe('high');

    const webhook = parsed.endpoints.find((e) => e.operationId === 'receiveWebhook')!;
    expect(webhook.isWebhookReceiver).toBe(true);
  });

  it('imports Postman Collection v2.1 specifications cleanly', () => {
    const postman = JSON.stringify({
      info: {
        name: 'Vehicle Daddy API',
        schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',
      },
      item: [
        {
          name: 'Services',
          item: [
            {
              name: 'List Services',
              request: {
                method: 'GET',
                url: {
                  raw: 'https://api.vehicledaddy.example/v1/services?active=true',
                  host: ['api', 'vehicledaddy', 'example'],
                  path: ['v1', 'services'],
                  query: [{ key: 'active', value: 'true' }],
                },
                header: [{ key: 'x-tenant-id', value: '{{TENANT_ID}}' }],
              },
            },
          ],
        },
      ],
    });

    const parsed = parseOpenApiDocument(postman);
    expect(parsed.title).toBe('Vehicle Daddy API');
    expect(parsed.endpoints).toHaveLength(1);
    expect(parsed.endpoints[0]?.method).toBe('GET');
    expect(parsed.endpoints[0]?.parameters.some((p) => p.in === 'query' && p.name === 'active')).toBe(true);
    expect(parsed.endpoints[0]?.parameters.some((p) => p.in === 'header' && p.name === 'x-tenant-id')).toBe(true);
  });

  it('converts headers to valid POSIX env var names and excludes HMAC signature headers', () => {
    expect(toValidEnvVarName('x-tenant-id')).toBe('X_TENANT_ID');
    expect(isValidEnvVarName('X_TENANT_ID')).toBe(true);
    expect(isValidEnvVarName('x-tenant-id')).toBe(false);

    const used = new Map<string, string>();
    const tenantMeta = buildVariableMetadata({
      originalName: 'x-tenant-id',
      headerName: 'x-tenant-id',
      required: true,
      affectedEndpoints: ['getUser'],
      usedEnvNames: used,
    });
    expect(tenantMeta?.envVarName).toBe('X_TENANT_ID');
    expect(tenantMeta?.classification).toBe('tenant_identifier');

    const sigMeta = buildVariableMetadata({
      originalName: 'x-hub-signature-256',
      headerName: 'x-hub-signature-256',
      required: true,
      affectedEndpoints: ['receiveWebhook'],
      usedEnvNames: used,
    });
    expect(sigMeta).toBeNull();

    const webhookCheck = classifyWebhookEndpoint({
      method: 'POST',
      path: '/events',
      headerNames: ['x-hub-signature-256'],
    });
    expect(webhookCheck.isWebhookReceiver).toBe(true);
    expect(webhookCheck.excludeFromAiToolsByDefault).toBe(true);
  });

  it('runs 13-stage pre-deployment validation and blocks on missing X_TENANT_ID until configured', () => {
    const endpoints = [
      {
        id: 'ep-1',
        name: 'listUsers',
        method: 'GET',
        url: 'https://api.example.com/users',
        description: 'List users for the configured tenant',
        pathParams: [],
        headers: [{ key: 'x-tenant-id', value: '${X_TENANT_ID}' }],
        envVars: ['X_TENANT_ID'],
      },
      {
        id: 'ep-2',
        name: 'receiveWebhook',
        method: 'POST',
        url: 'https://api.example.com/webhooks/inbound',
        description: 'Inbound webhook receiver',
        pathParams: [],
        headers: [{ key: 'x-hub-signature-256', value: '${X_HUB_SIGNATURE_256}' }],
        envVars: [],
      },
    ];

    const blocked = runPreDeploymentValidation({
      serverName: 'test-server',
      endpoints,
      configuredSecrets: {},
    });
    expect(blocked.lifecycleState).toBe('CONFIGURATION_REQUIRED');
    expect(blocked.canDeploy).toBe(false);
    expect(blocked.stages).toHaveLength(13);
    expect(blocked.issues.some((i) => i.code === 'MISSING_TENANT_ID')).toBe(true);
    expect(blocked.requiredVariables.map((v) => v.envVarName)).toEqual(['X_TENANT_ID']);

    const ready = runPreDeploymentValidation({
      serverName: 'test-server',
      endpoints,
      configuredSecrets: { X_TENANT_ID: 'tenant_abc' },
      generatedFiles: [{ path: 'src/server.ts', content: '// ok' }],
    });
    expect(ready.lifecycleState).toBe('READY_TO_DEPLOY');
    expect(ready.canDeploy).toBe(true);
    expect(ready.counts.disabledTools).toBe(1);
  });

  it('emits MCP server with proper parameter locations and excludes webhook receivers', () => {
    const buildResult: ToolBlueprintBuildResult = {
      version: '1.0',
      projectName: 'general-app',
      rejectedCount: 0,
      approvedCount: 2,
      highRiskApprovedCount: 0,
      warnings: [],
      blueprints: [
        {
          toolId: 'bp_1',
          toolName: 'create_order',
          shortDescription: 'Create a customer order',
          detailedDescription: 'Create a customer order with query filter and tenant header',
          inputSchema: {
            type: 'object',
            properties: {
              dryRun: { type: 'string' },
              body: { type: 'object' },
            },
            additionalProperties: false,
          },
          sourceFunctionId: 'fn_1',
          sourceFilePath: 'openapi.json',
          sourceLanguage: 'typescript',
          adapterType: 'http',
          adapterReason: 'OpenAPI HTTP endpoint',
          endpoint: {
            endpointId: 'ep_1',
            method: 'POST',
            path: '/orders',
            handlerName: 'createOrder',
            parameters: [],
            queryParameters: ['dryRun'],
            staticHeaders: { 'x-tenant-id': '${X_TENANT_ID}' },
          },
          authRequired: false,
          riskLevel: 'medium',
          suitable: true,
          sideEffects: ['Creates order'],
          evidenceRefs: [],
          confidence: 100,
          warnings: [],
          approvalStatus: 'approved',
          approvalReasons: ['Valid'],
          usedAiAnalysis: false,
        },
        {
          toolId: 'bp_2',
          toolName: 'inbound_webhook',
          shortDescription: 'Receive inbound webhook events',
          detailedDescription: 'Webhook receiver',
          inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          sourceFunctionId: 'fn_2',
          sourceFilePath: 'openapi.json',
          sourceLanguage: 'typescript',
          adapterType: 'http',
          adapterReason: 'OpenAPI HTTP endpoint',
          endpoint: {
            endpointId: 'ep_2',
            method: 'POST',
            path: '/webhooks/inbound',
            handlerName: 'receiveWebhook',
            parameters: [],
            isWebhookReceiver: true,
          },
          authRequired: false,
          riskLevel: 'medium',
          suitable: true,
          sideEffects: [],
          evidenceRefs: [],
          confidence: 100,
          warnings: [],
          approvalStatus: 'approved',
          approvalReasons: ['Valid'],
          usedAiAnalysis: false,
        },
      ],
    };

    const emitted = emitTypeScriptMcpProject(buildResult);
    expect(emitted.registeredTools.map((t) => t.toolName)).toEqual(['create_order']);
    expect(emitted.skippedTools.some((s) => s.toolName === 'inbound_webhook')).toBe(true);

    const toolsFile = emitted.files.find((f) => f.path === 'src/tools.ts')!;
    expect(toolsFile.content).toContain('"queryParameters"');
    expect(toolsFile.content).toContain('"staticHeaders"');
    const adapterFile = emitted.files.find((f) => f.path === 'src/adapters/http-adapter.ts')!;
    expect(adapterFile.content).toContain('deduplicateBasePath');
    expect(adapterFile.content).toContain('classifyHttpFailure');
  });

  it('discovers authorized relevant tools from Knowledge Graph without high-risk leakage', () => {
    const now = new Date().toISOString();
    const kg = buildKnowledgeGraphExport({
      application: {
        schemaVersion: '1.0',
        id: 'app-1',
        tenantId: 't-1',
        workspaceId: 'ws-1',
        name: 'CRM',
        baseUrl: 'https://crm.example.com',
        authMode: 'bearer',
        status: 'active',
        createdBy: 'u-1',
        createdAt: now,
        updatedAt: now,
      },
      specifications: [],
      endpoints: [],
      mcpServers: [],
      mcpTools: [],
      capabilities: [
        ApplicationCapabilitySchema.parse({
          schemaVersion: '1.0',
          capabilityId: 'cap-1',
          tenantId: 't-1',
          workspaceId: 'ws-1',
          applicationId: 'app-1',
          sourceType: 'openapi',
          sourceReference: '/customers',
          protocol: 'http',
          name: 'list_customers',
          description: 'List CRM customers',
          authRequirements: { required: false, schemes: [] },
          permissionRequirements: ['crm:read'],
          riskLevel: 'low',
          isReadOnly: true,
          enabled: true,
          createdAt: now,
          updatedAt: now,
        }),
        ApplicationCapabilitySchema.parse({
          schemaVersion: '1.0',
          capabilityId: 'cap-2',
          tenantId: 't-1',
          workspaceId: 'ws-1',
          applicationId: 'app-1',
          sourceType: 'openapi',
          sourceReference: '/customers/delete',
          protocol: 'http',
          name: 'delete_all_customers',
          description: 'Delete all CRM customers',
          authRequirements: { required: true, schemes: ['bearer'] },
          permissionRequirements: ['crm:admin'],
          riskLevel: 'high',
          isReadOnly: false,
          enabled: true,
          createdAt: now,
          updatedAt: now,
        }),
      ],
    });

    const discovered = discoverRelevantCapabilities({
      knowledgeGraph: kg,
      query: 'customers',
      allowHighRisk: false,
      callerPermissions: ['crm:read'],
    });
    expect(discovered.map((c) => c.name)).toEqual(['list_customers']);
  });
});
