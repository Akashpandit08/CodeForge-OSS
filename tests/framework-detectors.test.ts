import { describe, expect, it } from 'vitest';
import { FrameworkDetectorRegistry } from '@codeforge/framework-detectors';
import { TypeScriptParser } from '@codeforge/parser-typescript';
import { PythonParser } from '@codeforge/parser-python';

describe('FrameworkDetectorRegistry', () => {
  it('detects NestJS with confidence and evidence', async () => {
    const tsParser = new TypeScriptParser();
    const parsed = await tsParser.parse(
      'src/app.controller.ts',
      `import { Controller, Get } from '@nestjs/common';
@Controller('/health')
export class HealthController {
  @Get('/')
  check() { return 'ok'; }
}`,
    );

    const registry = new FrameworkDetectorRegistry();
    const detected = registry.detectAll({
      configFiles: [
        {
          name: 'package.json',
          relativePath: 'package.json',
          content: JSON.stringify({ dependencies: { '@nestjs/core': '^10.0.0' } }),
        },
      ],
      parsedResults: [parsed],
    });

    expect(detected).toHaveLength(1);
    expect(detected[0]).toMatchObject({
      id: 'nestjs',
      name: 'NestJS',
      language: 'typescript',
    });
    expect(detected[0]!.confidence).toBeGreaterThanOrEqual(0.8);
    expect(detected[0]!.evidence.length).toBeGreaterThanOrEqual(2);
  });

  it('detects FastAPI and Django from Python manifests and imports', async () => {
    const pyParser = new PythonParser();
    const parsed = await pyParser.parse(
      'app/main.py',
      `from fastapi import FastAPI
from django.conf import settings
app = FastAPI()
@app.get("/ping")
def ping(): return "pong"
`,
    );

    const registry = new FrameworkDetectorRegistry();
    const detected = registry.detectAll({
      configFiles: [
        {
          name: 'requirements.txt',
          relativePath: 'requirements.txt',
          content: 'fastapi==0.115.0\ndjango==5.1.0\n',
        },
      ],
      parsedResults: [parsed],
    });

    const ids = detected.map((d) => d.id);
    expect(ids).toContain('fastapi');
    expect(ids).toContain('django');
  });

  it('does not falsely detect a framework from a filename alone', async () => {
    const tsParser = new TypeScriptParser();
    const parsed = await tsParser.parse('src/express.ts', 'export const x = 42;\n');

    const registry = new FrameworkDetectorRegistry();
    const detected = registry.detectAll({
      configFiles: [],
      parsedResults: [parsed],
    });

    expect(detected).toHaveLength(0);
  });
});
