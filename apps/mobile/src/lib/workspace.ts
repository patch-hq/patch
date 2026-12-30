// How a screen finds the workspace it belongs to (spec/15 § Files): the subject whose files are its tabs, and
// whether its own tab is the one showing. Everything that opens a file or a folder goes through here, so no
// caller knows what a workspace is.

import { FIRST_TAB, subjectKey, useNavStore, useTabsStore, type Subject } from '@patch/client';
import { useRouter, type Href } from 'expo-router';
import React from 'react';
import { childPath } from './filePaths';

/** Where to open a file: a 1-based line, or text to find (the first line holding it). */
export interface FileAt {
  line?: number;
  find?: string;
}

export const FILES: Subject = { kind: 'files' };

/** The subject of the screen being drawn; null on a screen that is not part of a workspace. */
export const SubjectContext = React.createContext<Subject | null>(null);
/** Whether the first tab of the subject is the one showing; it is in front only then. */
export const PaneActiveContext = React.createContext(true);

export const usePaneActive = (): boolean => React.useContext(PaneActiveContext);

/** A subject as route params, and back; the params of a screen that is none are an error. */
export function subjectParams(s: Subject): { kind: string; id?: string } {
  return s.kind === 'chat'
    ? { kind: 'chat', id: s.chatId }
    : s.kind === 'newChat'
      ? { kind: 'newChat', id: s.draft }
      : { kind: 'files' };
}

export function parseSubject(p: { kind?: string; id?: string }): Subject {
  if (p.kind === 'files') return FILES;
  if (p.kind === 'chat' && p.id) return { kind: 'chat', chatId: p.id };
  if (p.kind === 'newChat' && p.id) return { kind: 'newChat', draft: p.id };
  throw new Error(`Not a workspace subject: ${JSON.stringify(p)}`);
}

/** Show the subject's own tab; a subject with no file open is already showing it. */
export function showFirstTab(subject: Subject): void {
  const key = subjectKey(subject);
  if (useTabsStore.getState().workspaces.some((w) => w.id === key)) {
    useTabsStore.getState().activate(subject, FIRST_TAB);
  }
}

const FILES_TAB: Href = '/(tabs)/files';

/** Open a file as a tab of the screen's workspace; outside a workspace, of the Files tab's. */
export function useOpenFile(): (hostId: string, path: string, at?: FileAt) => void {
  const router = useRouter();
  const subject = React.useContext(SubjectContext);
  return React.useCallback(
    (hostId, path, at = {}) => {
      useTabsStore.getState().open(subject ?? FILES, { kind: 'file', hostId, path, ...at });
      if (subject === null) router.navigate(FILES_TAB);
    },
    [router, subject],
  );
}

/** Show a folder: browsed from Open a file in a chat, the open folder of the Files tab elsewhere. */
export function useOpenFolder(): (hostId: string, path: string) => void {
  const router = useRouter();
  const subject = React.useContext(SubjectContext);
  return React.useCallback(
    (hostId, path) => {
      if (subject !== null && subject.kind !== 'files') {
        router.push({
          pathname: '/open-file',
          params: { ...subjectParams(subject), hostId, browse: path },
        });
        return;
      }
      useNavStore.getState().trailCutTo(-1);
      useNavStore.getState().trailPush(hostId, path);
      showFirstTab(FILES);
      if (subject === null) router.navigate(FILES_TAB);
    },
    [router, subject],
  );
}

/** Open what a file token names, from the chat's `folder`: a file, or a folder (`/` at its end). */
export function useOpenReference(): (hostId: string, folder: string, path: string) => void {
  const openFile = useOpenFile();
  const openFolder = useOpenFolder();
  return React.useCallback(
    (hostId, folder, path) => {
      const absolute = childPath(folder.replace(/(?<=.)\/$/, ''), path);
      if (path.endsWith('/')) openFolder(hostId, absolute.slice(0, -1));
      else openFile(hostId, absolute);
    },
    [openFile, openFolder],
  );
}

/** Open a file: the screen that searches and browses, for the subject's workspace; `typing` opens it ready to type. */
export function useOpenFileScreen(): (at?: { hostId?: string; typing?: boolean }) => void {
  const router = useRouter();
  const subject = React.useContext(SubjectContext) ?? FILES;
  return React.useCallback(
    ({ hostId, typing } = {}) =>
      router.push({
        pathname: '/open-file',
        params: {
          ...subjectParams(subject),
          ...(hostId && { hostId }),
          ...(typing && { typing: '1' }),
        },
      }),
    [router, subject],
  );
}
