/**
 * The languages the picker offers, highlighted by lowlight's bundled `common` set. Mermaid has no
 * grammar there; a Mermaid block shows its drawing under the code instead.
 */
export interface Language {
  /** The name written after the fence, and lowlight's name for it. */
  id: string;
  label: string;
  aliases?: string[];
}

export const LANGUAGES: Language[] = [
  { id: 'plaintext', label: 'Plain text', aliases: ['text', 'txt', 'plain'] },
  { id: 'bash', label: 'Bash', aliases: ['sh', 'zsh'] },
  { id: 'c', label: 'C', aliases: ['h'] },
  { id: 'cpp', label: 'C++', aliases: ['c++', 'cc', 'hpp', 'cxx'] },
  { id: 'csharp', label: 'C#', aliases: ['cs', 'c#'] },
  { id: 'css', label: 'CSS' },
  { id: 'diff', label: 'Diff', aliases: ['patch'] },
  { id: 'go', label: 'Go', aliases: ['golang'] },
  { id: 'graphql', label: 'GraphQL', aliases: ['gql'] },
  { id: 'xml', label: 'HTML and XML', aliases: ['html', 'svg', 'xhtml', 'plist'] },
  { id: 'ini', label: 'INI and TOML', aliases: ['toml'] },
  { id: 'java', label: 'Java', aliases: ['jsp'] },
  { id: 'javascript', label: 'JavaScript', aliases: ['js', 'jsx', 'mjs', 'cjs'] },
  { id: 'json', label: 'JSON', aliases: ['jsonc', 'json5'] },
  { id: 'kotlin', label: 'Kotlin', aliases: ['kt', 'kts'] },
  { id: 'less', label: 'Less' },
  { id: 'lua', label: 'Lua' },
  { id: 'makefile', label: 'Makefile', aliases: ['make', 'mk'] },
  { id: 'markdown', label: 'Markdown', aliases: ['md', 'mkdown'] },
  { id: 'mermaid', label: 'Mermaid' },
  { id: 'objectivec', label: 'Objective-C', aliases: ['objc', 'mm'] },
  { id: 'perl', label: 'Perl', aliases: ['pl', 'pm'] },
  { id: 'php', label: 'PHP' },
  { id: 'python', label: 'Python', aliases: ['py', 'gyp'] },
  { id: 'r', label: 'R' },
  { id: 'ruby', label: 'Ruby', aliases: ['rb', 'gemspec'] },
  { id: 'rust', label: 'Rust', aliases: ['rs'] },
  { id: 'scss', label: 'SCSS' },
  { id: 'shell', label: 'Shell session', aliases: ['console', 'shellsession'] },
  { id: 'sql', label: 'SQL' },
  { id: 'swift', label: 'Swift' },
  { id: 'typescript', label: 'TypeScript', aliases: ['ts', 'tsx', 'mts', 'cts'] },
  { id: 'yaml', label: 'YAML', aliases: ['yml'] },
];

const byName = new Map<string, Language>();
for (const l of LANGUAGES) {
  byName.set(l.id, l);
  for (const a of l.aliases ?? []) byName.set(a, l);
}

/** The fence's language name (the first word of the info string), or null. */
export function fenceLanguage(info: unknown): string | null {
  const word = typeof info === 'string' ? info.trim().split(/\s+/)[0] : '';
  return word ? word : null;
}

/** The fence info with its language replaced and any metadata after it kept. */
export function withLanguage(info: unknown, language: string | null): string | null {
  const rest = typeof info === 'string' ? info.trim().split(/\s+/).slice(1).join(' ') : '';
  return [language, rest].filter(Boolean).join(' ') || null;
}

export function findLanguage(name: string | null): Language | undefined {
  return name ? byName.get(name.toLowerCase()) : undefined;
}

/** What the picker shows for a fence language: its label, or the name as written. */
export function languageLabel(name: string | null): string {
  if (!name) return 'Plain text';
  return findLanguage(name)?.label ?? name;
}

/** Languages matching a search, by label, name or alias. */
export function searchLanguages(query: string): Language[] {
  const q = query.trim().toLowerCase();
  if (!q) return LANGUAGES;
  const starts: Language[] = [];
  const contains: Language[] = [];
  for (const l of LANGUAGES) {
    const names = [l.label.toLowerCase(), l.id, ...(l.aliases ?? [])];
    if (names.some((n) => n.startsWith(q))) starts.push(l);
    else if (names.some((n) => n.includes(q))) contains.push(l);
  }
  return [...starts, ...contains];
}
