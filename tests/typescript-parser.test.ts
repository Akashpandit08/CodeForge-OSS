import { describe, expect, it } from 'vitest';
import { TypeScriptParser } from '@codeforge/parser-typescript';

describe('TypeScriptParser', () => {
  const parser = new TypeScriptParser();

  it('extracts functions, classes, inheritance, imports, and NestJS routes', async () => {
    const code = `
import { Controller, Get, Post } from '@nestjs/common';
import { BaseController } from './base.controller';

export interface Serializable {
  toJSON(): string;
}

/**
 * Compute sum of two numbers.
 */
export async function addNumbers(a: number, b: number = 0): Promise<number> {
  return a + b;
}

@Controller('/users')
export class UsersController extends BaseController implements Serializable {
  private readonly version: string = '1.0';

  @Get('/:id')
  async getUser(id: string): Promise<string> {
    return id;
  }

  @Post('/')
  createUser(): string {
    return 'created';
  }

  toJSON(): string {
    return '{}';
  }
}
`;
    const result = await parser.parse('src/users.controller.ts', code);

    expect(result.file.parseStatus).toBe('success');
    expect(result.imports).toHaveLength(2);
    expect(result.imports[0]).toMatchObject({
      source: '@nestjs/common',
      packageName: '@nestjs/common',
      isRelative: false,
      symbols: ['Controller', 'Get', 'Post'],
    });
    expect(result.imports[1]).toMatchObject({
      source: './base.controller',
      isRelative: true,
    });

    const addFn = result.functions.find((f) => f.name === 'addNumbers');
    expect(addFn).toMatchObject({
      isExported: true,
      isAsync: true,
      returnType: 'Promise<number>',
      documentation: 'Compute sum of two numbers.',
    });
    expect(addFn?.parameters).toEqual([
      { name: 'a', type: 'number', optional: false, defaultValue: undefined },
      { name: 'b', type: 'number', optional: true, defaultValue: '0' },
    ]);
    expect(addFn?.mcpCandidate?.isCandidate).toBe(true);

    expect(result.classes).toHaveLength(1);
    expect(result.classes[0]).toMatchObject({
      name: 'UsersController',
      extends: ['BaseController'],
      implements: ['Serializable'],
      isExported: true,
    });
    expect(result.classes[0]?.properties[0]).toMatchObject({
      name: 'version',
      visibility: 'private',
      isReadonly: true,
    });

    expect(result.endpoints).toHaveLength(2);
    expect(result.endpoints[0]).toMatchObject({
      method: 'GET',
      path: '/users/:id',
      framework: 'nestjs',
      controllerName: 'UsersController',
      handlerName: 'getUser',
      parameters: ['id'],
    });
    expect(result.endpoints[1]).toMatchObject({
      method: 'POST',
      path: '/users',
      framework: 'nestjs',
      handlerName: 'createUser',
    });
  });

  it('extracts Express and Fastify routes', async () => {
    const code = `
import express from 'express';
import Fastify from 'fastify';

const app = express();
app.get('/items/:itemId', getItemHandler);

const fastify = Fastify();
fastify.route({
  method: 'POST',
  url: '/orders',
  handler: createOrder,
});
`;
    const result = await parser.parse('src/routes.ts', code);
    expect(result.endpoints).toHaveLength(2);
    expect(result.endpoints[0]).toMatchObject({
      method: 'GET',
      path: '/items/:itemId',
      framework: 'express',
      handlerName: 'getItemHandler',
      parameters: ['itemId'],
    });
    expect(result.endpoints[1]).toMatchObject({
      method: 'POST',
      path: '/orders',
      framework: 'fastify',
      handlerName: 'createOrder',
    });
  });

  it('handles malformed TypeScript files without crashing', async () => {
    const malformed = `
export function broken(a: number {
  return a + ;
}
`;
    const result = await parser.parse('src/broken.ts', malformed);
    expect(result.file.parseStatus).toBe('error');
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});
