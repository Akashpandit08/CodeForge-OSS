import { describe, expect, it } from 'vitest';
import { GoParser } from '@codeforge/parser-go';
import { JavaParser } from '@codeforge/parser-java';
import { RustParser } from '@codeforge/parser-rust';
import { CSharpParser } from '@codeforge/parser-csharp';
import { ParserRegistry } from '@codeforge/core';

describe('Multi-language parsers (Go, Java, Rust, C#)', () => {
  it('registers all 6 languages in ParserRegistry', () => {
    const registry = new ParserRegistry();
    expect(registry.listSupportedLanguages()).toEqual([
      'typescript',
      'python',
      'go',
      'java',
      'rust',
      'csharp',
    ]);
  });

  it('parses Go structs, methods, functions, imports, and routes', async () => {
    const parser = new GoParser();
    const result = await parser.parse(
      'main.go',
      `package main

import (
  "fmt"
  "net/http"
)

type UserService struct {
  Name string
}

// GetUser fetches a user by ID.
func (s *UserService) GetUser(id string) (string, error) {
  return fmt.Sprintf("user:%s", id), nil
}

func registerRoutes(r Router) {
  r.GET("/users", GetUser)
}
`,
    );

    expect(result.imports).toHaveLength(2);
    expect(result.classes.map((c) => c.name)).toEqual(['UserService']);
    expect(result.functions.map((f) => f.name)).toEqual(['GetUser', 'registerRoutes']);
    expect(result.functions[0]?.className).toBe('UserService');
    expect(result.functions[0]?.isExported).toBe(true);
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]?.method).toBe('GET');
  });

  it('parses Java classes, methods, annotations, and Spring endpoints', async () => {
    const parser = new JavaParser();
    const result = await parser.parse(
      'UserController.java',
      `import org.springframework.web.bind.annotation.GetMapping;

public class UserController {
  /**
   * Fetch user by id.
   */
  @GetMapping("/users")
  public String getUser(String id) {
    return id;
  }
}
`,
    );

    expect(result.imports).toHaveLength(1);
    expect(result.classes.map((c) => c.name)).toEqual(['UserController']);
    expect(result.functions.map((f) => f.name)).toEqual(['getUser']);
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]?.path).toBe('/users');
  });

  it('parses Rust structs, impl methods, async fns, and route attributes', async () => {
    const parser = new RustParser();
    const result = await parser.parse(
      'lib.rs',
      `use actix_web::{get, HttpResponse};

pub struct OrderService {
  pub count: usize,
}

impl OrderService {
  pub async fn create_order(&self, id: String) -> String {
    id
  }
}

#[get("/health")]
pub async fn health() -> HttpResponse {
  HttpResponse::Ok()
}
`,
    );

    expect(result.imports).toHaveLength(1);
    expect(result.classes.map((c) => c.name)).toEqual(['OrderService']);
    expect(result.functions.map((f) => f.name)).toEqual(['create_order', 'health']);
    expect(result.functions[0]?.isAsync).toBe(true);
    expect(result.functions[0]?.className).toBe('OrderService');
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]?.method).toBe('GET');
  });

  it('parses C# classes, async methods, and ASP.NET attributes', async () => {
    const parser = new CSharpParser();
    const result = await parser.parse(
      'OrdersController.cs',
      `using System.Threading.Tasks;

public class OrdersController
{
    /// <summary>Gets an order by ID.</summary>
    [HttpGet("/orders")]
    public async Task<string> GetOrderAsync(string id)
    {
        return id;
    }
}
`,
    );

    expect(result.imports).toHaveLength(1);
    expect(result.classes.map((c) => c.name)).toEqual(['OrdersController']);
    expect(result.functions.map((f) => f.name)).toEqual(['GetOrderAsync']);
    expect(result.functions[0]?.isAsync).toBe(true);
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]?.method).toBe('GET');
  });
});
