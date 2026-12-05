import type { LanguageParser, SupportedLanguage } from '@codeforge/shared';
import { TypeScriptParser } from '@codeforge/parser-typescript';
import { PythonParser } from '@codeforge/parser-python';
import { GoParser } from '@codeforge/parser-go';
import { JavaParser } from '@codeforge/parser-java';
import { RustParser } from '@codeforge/parser-rust';
import { CSharpParser } from '@codeforge/parser-csharp';

export class ParserRegistry {
  private readonly parsers = new Map<SupportedLanguage, LanguageParser>();

  constructor(initialParsers?: LanguageParser[]) {
    const defaults = initialParsers ?? [
      new TypeScriptParser(),
      new PythonParser(),
      new GoParser(),
      new JavaParser(),
      new RustParser(),
      new CSharpParser(),
    ];
    for (const parser of defaults) {
      this.register(parser);
    }
  }

  register(parser: LanguageParser): void {
    this.parsers.set(parser.language, parser);
  }

  getByLanguage(language: SupportedLanguage): LanguageParser | undefined {
    return this.parsers.get(language);
  }

  getForFile(filePath: string): LanguageParser | undefined {
    for (const parser of this.parsers.values()) {
      if (parser.canParse(filePath)) {
        return parser;
      }
    }
    return undefined;
  }

  listSupportedLanguages(): SupportedLanguage[] {
    return [...this.parsers.keys()];
  }
}
