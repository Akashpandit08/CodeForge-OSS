import type { LanguageParser, SupportedLanguage } from '@omneaxa/shared';
import { TypeScriptParser } from '@omneaxa/parser-typescript';
import { PythonParser } from '@omneaxa/parser-python';
import { GoParser } from '@omneaxa/parser-go';
import { JavaParser } from '@omneaxa/parser-java';
import { RustParser } from '@omneaxa/parser-rust';
import { CSharpParser } from '@omneaxa/parser-csharp';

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
