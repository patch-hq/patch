// What a search found (spec/15 § Files): files and folders by name, the project's own ahead of the rest, then
// lines inside files.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { space, typography, useTheme } from '../../lib/theme';
import { baseName, childPath, tilde } from '../../lib/filePaths';
import type { FileSearch } from '../../lib/useFileSearch';
import { Spinner } from '../ui/Spinner';
import { FileRow } from './FileRow';
import { Section } from './Section';

/** `text` with the first place `query` stands in it picked out. */
function Marked({ text, query }: { text: string; query: string }): React.ReactElement {
  const colors = useTheme();
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) return <>{text}</>;
  const end = at + query.length;
  return (
    <>
      {text.slice(0, at)}
      <Text style={{ color: colors.leaf }}>{text.slice(at, end)}</Text>
      {text.slice(end)}
    </>
  );
}

export function FileSearchResults({
  search,
  query,
  root,
  home,
  project,
  onOpen,
  onFolder,
  children,
}: {
  search: FileSearch;
  query: string;
  /** What the found paths are relative to; a project outside it is found by absolute path. */
  root: string;
  home: string | null;
  project: string | null;
  onOpen(path: string, line?: number): void;
  onFolder(path: string): void;
  /** What else can be done with the text, shown once the search has finished. */
  children?: React.ReactNode;
}): React.ReactElement {
  const colors = useTheme();
  const abs = (found: string): string => (found.startsWith('/') ? found : childPath(root, found));
  const inside = (path: string): boolean => project !== null && path.startsWith(`${project}/`);
  /** Where a match is: from the project for one inside it, else from home. */
  const shown = (path: string): string =>
    inside(path) ? path.slice(project!.length + 1) : tilde(path, home);
  const named = [
    ...search.names.map((p) => ({ path: abs(p), kind: 'file' as const })),
    ...search.folders.map((p) => ({ path: abs(p), kind: 'dir' as const })),
  ];
  const groups = project
    ? [
        { title: `In ${baseName(project)}`, found: named.filter((n) => inside(n.path)) },
        { title: 'Other projects', found: named.filter((n) => !inside(n.path)) },
      ]
    : [{ title: 'Files and folders', found: named }];
  const nothing = named.length === 0 && search.lines.length === 0;
  const note = { ...typography.body, color: colors.ink3, padding: space.lg };
  return (
    <>
      {groups
        .filter((g) => g.found.length > 0)
        .map((g) => (
          <Section key={g.title} title={g.title}>
            {g.found.map(({ path, kind }) => {
              const at = shown(path);
              return (
                <FileRow
                  key={`${kind}:${path}`}
                  label={baseName(path)}
                  name={<Marked text={baseName(path)} query={query} />}
                  kind={kind}
                  detail={at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : undefined}
                  stacked
                  chevron={kind === 'dir'}
                  onPress={() => (kind === 'dir' ? onFolder(path) : onOpen(path))}
                />
              );
            })}
          </Section>
        ))}
      {search.lines.length > 0 ? (
        <Section title="Inside files">
          {search.lines.map((m, i) => (
            <Pressable
              key={`${m.path}:${m.line}:${i}`}
              testID="search-hit"
              accessibilityRole="button"
              onPress={() => onOpen(abs(m.path), m.line)}
              style={{ paddingHorizontal: space.md + 2, paddingVertical: space.md }}
            >
              <Text
                numberOfLines={1}
                ellipsizeMode="head"
                style={{ ...typography.rowTitle, color: colors.ink }}
              >
                {shown(abs(m.path))}
              </Text>
              <Text numberOfLines={1} style={{ ...typography.code, color: colors.ink2 }}>
                <Text style={{ color: colors.inkFaint }}>{m.line} </Text>
                <Marked text={m.preview.trim()} query={query} />
              </Text>
            </Pressable>
          ))}
        </Section>
      ) : null}
      {search.searching ? null : children}
      {search.searching ? (
        <Spinner
          size={20}
          color={colors.ink3}
          testID="search-running"
          style={{ alignSelf: 'center', marginTop: space.xl }}
        />
      ) : null}
      {search.truncated && !search.searching ? (
        <Text style={note}>
          {nothing
            ? 'Nothing found, but not everything could be searched'
            : 'Some matches are not shown. Narrow the search.'}
        </Text>
      ) : null}
      {search.error ? <Text style={{ ...note, color: colors.red }}>{search.error}</Text> : null}
      {!search.searching && !search.error && !search.truncated && nothing ? (
        <Text style={note}>Nothing found</Text>
      ) : null}
    </>
  );
}
