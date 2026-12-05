import { describe, expect, it } from 'vitest';
import { PythonParser } from '@codeforge/parser-python';

describe('PythonParser', () => {
  const parser = new PythonParser();

  it('extracts functions, classes, docstrings, imports, and FastAPI/Flask routes', async () => {
    const code = `
from fastapi import FastAPI
from .models import User

app = FastAPI()

class BaseRepo:
    pass

class UserRepo(BaseRepo):
    """Repository for users."""
    table_name: str = "users"

    def find_user(self, user_id: str) -> dict:
        """Find a user by ID."""
        return {"id": user_id}

@app.get("/users/{user_id}")
async def read_user(user_id: str, active: bool = True) -> dict:
    """Read a user from the API."""
    return {"user_id": user_id, "active": active}

@app.route("/legacy", methods=["GET", "POST"])
def legacy_handler():
    return "ok"
`;
    const result = await parser.parse('app/main.py', code);

    expect(result.file.parseStatus).toBe('success');
    expect(result.imports).toHaveLength(2);
    expect(result.imports[0]).toMatchObject({
      source: 'fastapi',
      packageName: 'fastapi',
      symbols: ['FastAPI'],
      isRelative: false,
    });
    expect(result.imports[1]).toMatchObject({
      source: '.models',
      symbols: ['User'],
      isRelative: true,
    });

    const readUser = result.functions.find((f) => f.name === 'read_user');
    expect(readUser).toMatchObject({
      isAsync: true,
      isExported: true,
      returnType: 'dict',
      documentation: 'Read a user from the API.',
    });
    expect(readUser?.parameters).toEqual([
      { name: 'user_id', type: 'str', optional: false },
      { name: 'active', type: 'bool', optional: true, defaultValue: 'True' },
    ]);
    expect(readUser?.mcpCandidate?.isCandidate).toBe(true);

    const userRepo = result.classes.find((c) => c.name === 'UserRepo');
    expect(userRepo).toMatchObject({
      name: 'UserRepo',
      extends: ['BaseRepo'],
      documentation: 'Repository for users.',
    });
    expect(userRepo?.properties[0]).toMatchObject({
      name: 'table_name',
      type: 'str',
    });
    expect(userRepo?.methods).toHaveLength(1);

    expect(result.endpoints).toHaveLength(3);
    expect(result.endpoints[0]).toMatchObject({
      method: 'GET',
      path: '/users/{user_id}',
      framework: 'fastapi',
      handlerName: 'read_user',
      parameters: ['user_id'],
    });
    expect(result.endpoints[1]).toMatchObject({
      method: 'GET',
      path: '/legacy',
      framework: 'flask',
      handlerName: 'legacy_handler',
    });
    expect(result.endpoints[2]).toMatchObject({
      method: 'POST',
      path: '/legacy',
      framework: 'flask',
      handlerName: 'legacy_handler',
    });
  });

  it('handles malformed Python files without crashing', async () => {
    const malformed = `
def broken_func(x:
    return x
`;
    const result = await parser.parse('app/broken.py', malformed);
    expect(result.file.parseStatus).toBe('error');
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});
