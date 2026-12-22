import { markdown } from '@codemirror/lang-markdown';
import { yamlFrontmatter } from '@codemirror/lang-yaml';
import { LanguageDescription, type LanguageSupport } from '@codemirror/language';
import { languages } from '@codemirror/language-data';

export interface Language {
  /** Shown in the status line. */
  label: string;
  /** Prose reads better wrapped; code does not. */
  wrap: boolean;
  /** Resolves to null when the language has no highlighting. */
  load(): Promise<LanguageSupport | null>;
}

const name = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

const isMarkdown = (file: string): boolean => /\.(md|markdown|mdx)$/i.test(file);

/** The highlighting for `path`; files with no known language are plain text. */
export function languageOf(path: string): Language {
  const file = name(path);
  if (isMarkdown(file)) {
    return {
      label: 'Markdown',
      wrap: true,
      load: async () => yamlFrontmatter({ content: markdown({ codeLanguages: languages }) }),
    };
  }
  const found = LanguageDescription.matchFilename(languages, file);
  if (!found) return { label: 'Plain text', wrap: true, load: async () => null };
  return { label: found.name, wrap: false, load: () => found.load() };
}
