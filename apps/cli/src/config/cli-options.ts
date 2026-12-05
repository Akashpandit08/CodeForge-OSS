import { ConfigError, SupportedLanguageSchema, type SupportedLanguage } from '@codeforge/shared';

export type OutputFormat = 'text' | 'json';

export function parseLanguageOption(value?: string): SupportedLanguage[] | undefined {
  if (!value) return undefined;
  const items = value
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const parsed: SupportedLanguage[] = [];
  for (const item of items) {
    const result = SupportedLanguageSchema.safeParse(item);
    if (!result.success) {
      throw new ConfigError(
        `Unsupported language "${item}". Supported languages: ${SupportedLanguageSchema.options.join(', ')}.`,
      );
    }
    parsed.push(result.data);
  }
  return parsed;
}

export function parseOutputFormat(value?: string): OutputFormat {
  if (!value || value === 'text') return 'text';
  if (value === 'json') return 'json';
  throw new ConfigError(`Unsupported output format "${value}". Supported formats: text, json.`);
}
