// The phone's tabs: a chat (or a new chat, or the Files tab) is a subject, and the files opened from it are
// the tabs after it. A subject with no file open has no workspace. What is kept across restarts is the
// subject, which tab is active and the files; where each file was scrolled to lives in memory only.

import { chatRemoved } from '../chat/store.js';
import { pathAfter, pathsMoved } from '../files/places.js';
import { platform } from '../platform.js';
import { createAccountStore } from '../stores/accountStore.js';
import {
  newTab,
  newWorkspace,
  withTab,
  withoutTab,
  type Tab,
  type Workspace,
} from './workspace.js';

export type Subject =
  | { kind: 'chat'; chatId: string }
  | { kind: 'newChat'; draft: string }
  | { kind: 'files' };

/** `line` and `find` are where a link asked to land: one jump, taken once with `clearJump`. */
export interface FileRef {
  kind: 'file';
  hostId: string;
  path: string;
  line?: number;
  find?: string;
}

/** Where a file was left: the cursor and how far the page is scrolled. */
export interface View {
  line: number;
  col: number;
  top: number;
}

export type PhoneRef = Subject | FileRef;
export interface PhoneTab extends Tab<PhoneRef> {
  view?: View;
}
export type PhoneWorkspace = Workspace<PhoneRef, PhoneTab>;

/** Most subjects kept, the least recently used going first. */
export const MAX_WORKSPACES = 50;
/** Most files open under one subject; one more closes the leftmost that is not showing. */
export const MAX_FILE_TABS = 50;

const KEY = 'patch.tabs.v1';
/** The subject's own tab, in every workspace. */
export const FIRST_TAB = 'first';

export const subjectKey = (s: Subject): string =>
  s.kind === 'chat' ? `chat:${s.chatId}` : s.kind === 'newChat' ? `draft:${s.draft}` : 'files';

let counter = 0;
const tabId = (): string => `t${++counter}`;

const fileOf = (t: PhoneTab): FileRef => t.ref as FileRef;
const sameFile = (a: FileRef, b: FileRef): boolean => a.hostId === b.hostId && a.path === b.path;
const files = (w: PhoneWorkspace): FileRef[] => w.tabs.slice(1).map(fileOf);

type Stored = [Subject, number, { hostId: string; path: string }[]][];

const encode = (list: PhoneWorkspace[]): Stored =>
  list.map((w) => [
    w.subject as Subject,
    w.tabs.findIndex((t) => t.id === w.activeId),
    files(w).map(({ hostId, path }) => ({ hostId, path })),
  ]);

const bad = (): never => {
  throw new Error('unexpected shape');
};
const text = (v: unknown): string => (typeof v === 'string' ? v : bad());

type Loose = Record<string, unknown> | null;

function decodeSubject(v: Loose): Subject {
  if (v?.kind === 'chat') return { kind: 'chat', chatId: text(v.chatId) };
  if (v?.kind === 'newChat') return { kind: 'newChat', draft: text(v.draft) };
  return v?.kind === 'files' ? { kind: 'files' } : bad();
}

function decode(raw: unknown): PhoneWorkspace[] {
  if (!Array.isArray(raw)) return bad();
  return raw
    .slice(0, MAX_WORKSPACES)
    .map(([subject, active, held]: [Loose, number, NonNullable<Loose>[]]) => {
      const s = decodeSubject(subject);
      const tabs: PhoneTab[] = [newTab<PhoneRef>(s, FIRST_TAB)];
      for (const f of held.slice(0, MAX_FILE_TABS))
        tabs.push(
          newTab<PhoneRef>({ kind: 'file', hostId: text(f.hostId), path: text(f.path) }, tabId()),
        );
      const chosen = tabs[active] ?? bad();
      return { ...newWorkspace<PhoneRef>(s, tabs[0], subjectKey(s)), tabs, activeId: chosen.id };
    });
}

/** `w` with files that moved followed and files that went closed; `w` itself when none did. */
function follow(
  w: PhoneWorkspace,
  after: (hostId: string, path: string) => string | null,
): PhoneWorkspace {
  let out = w;
  for (const t of w.tabs.slice(1)) {
    const f = fileOf(t);
    const path = after(f.hostId, f.path);
    if (path === null) out = withoutTab(out, t.id);
    else if (path !== f.path)
      out = {
        ...out,
        tabs: out.tabs.map((x) => (x.id === t.id ? { ...x, ref: { ...f, path } } : x)),
      };
  }
  return out;
}

interface TabsState {
  /** Subjects with a file open, most recently used first. */
  workspaces: PhoneWorkspace[];
  /** Open `file` under `subject` and show it; one already open is switched to, and takes the new jump. */
  open(subject: Subject, file: FileRef): void;
  /** Show a tab of the subject's workspace. */
  activate(subject: Subject, tabId: string): void;
  /** Close a file tab; the one that takes its slot shows. The subject's own tab cannot close. */
  close(subject: Subject, tabId: string): void;
  /** The file took its jump. Nothing if the tab is gone. */
  clearJump(subject: Subject, tabId: string): void;
  /** Where the file was left, for when its page comes back. Never kept across restarts. Nothing if the tab is gone. */
  setView(subject: Subject, tabId: string, view: View): void;
  /** A draft was sent: its workspace is `to`'s. Where `to` has one, the files join it, those it has already not repeated. */
  resubject(from: Subject, to: Subject): void;
  /** A rename or delete on a host; reached from `pathsMoved`. */
  moved(hostId: string, from: string, to: string | null): void;
  /** A chat was deleted; reached from `chatRemoved`. */
  removed(chatId: string): void;
}

export const useTabsStore = createAccountStore<TabsState>((set, get) => {
  const save = (workspaces: PhoneWorkspace[]): void => {
    set({ workspaces });
    platform().storage.set(KEY, JSON.stringify(encode(workspaces)));
  };
  /** `w` first as the most recently used, or gone when it has no file. */
  const keep = (w: PhoneWorkspace): PhoneWorkspace[] => {
    const others = get().workspaces.filter((x) => x.id !== w.id);
    return (w.tabs.length > 1 ? [w, ...others] : others).slice(0, MAX_WORKSPACES);
  };
  const find = (subject: Subject): PhoneWorkspace | undefined =>
    get().workspaces.find((w) => w.id === subjectKey(subject));
  const edit = (subject: Subject, id: string, fn: (t: PhoneTab) => PhoneTab): void => {
    const w = find(subject);
    if (!w?.tabs.some((t) => t.id === id)) return;
    set({
      workspaces: get().workspaces.map((x) =>
        x === w ? { ...w, tabs: w.tabs.map((t) => (t.id === id ? fn(t) : t)) } : x,
      ),
    });
  };

  return {
    workspaces: [],
    open(subject, file) {
      const w =
        find(subject) ??
        newWorkspace<PhoneRef>(subject, newTab<PhoneRef>(subject, FIRST_TAB), subjectKey(subject));
      const held = w.tabs.find((t) => t.id !== FIRST_TAB && sameFile(fileOf(t), file));
      if (held) {
        const next = {
          ...w,
          tabs: w.tabs.map((t) => (t === held ? { ...t, ref: file } : t)),
          activeId: held.id,
        };
        return save(keep(next));
      }
      const room =
        w.tabs.length > MAX_FILE_TABS
          ? withoutTab(w, w.tabs.find((t, i) => i > 0 && t.id !== w.activeId)!.id)
          : w;
      const at = room.tabs.findIndex((t) => t.id === room.activeId) + 1;
      save(keep(withTab(room, newTab<PhoneRef>(file, tabId()), at)));
    },
    activate(subject, id) {
      const w = find(subject);
      if (!w?.tabs.some((t) => t.id === id))
        throw new Error(`Tab ${id} is not open under ${subjectKey(subject)}`);
      if (w.activeId !== id) save(keep({ ...w, activeId: id }));
    },
    close(subject, id) {
      const w = find(subject);
      if (id === FIRST_TAB) throw new Error('The first tab cannot close');
      if (w?.tabs.some((t) => t.id === id)) save(keep(withoutTab(w, id)));
    },
    clearJump: (subject, id) =>
      edit(subject, id, (t) => {
        const { line: _l, find: _f, ...ref } = fileOf(t);
        return { ...t, ref };
      }),
    setView: (subject, id, view) => edit(subject, id, (t) => ({ ...t, view })),
    resubject(from, to) {
      const w = find(from);
      if (!w) return;
      const target = find(to);
      const rest = get().workspaces.filter((x) => x !== w);
      if (!target) {
        const first = { ...w.tabs[0]!, ref: to };
        return save([
          { ...w, id: subjectKey(to), subject: to, tabs: [first, ...w.tabs.slice(1)] },
          ...rest,
        ]);
      }
      const joining = w.tabs
        .slice(1)
        .filter((t) => !files(target).some((f) => sameFile(f, fileOf(t))));
      save([
        { ...target, tabs: [...target.tabs, ...joining].slice(0, MAX_FILE_TABS + 1) },
        ...rest.filter((x) => x !== target),
      ]);
    },
    moved(hostId, from, to) {
      const after = pathAfter(hostId, from, to);
      const before = get().workspaces;
      const next = before.map((w) => follow(w, after));
      if (next.some((w, i) => w !== before[i])) save(next.filter((w) => w.tabs.length > 1));
    },
    removed(chatId) {
      const key = subjectKey({ kind: 'chat', chatId });
      if (get().workspaces.some((w) => w.id === key))
        save(get().workspaces.filter((w) => w.id !== key));
    },
  };
});

/** The open files of `subject`'s workspace, or nothing when it has none. */
export const useWorkspace = (subject: Subject): PhoneWorkspace | undefined =>
  useTabsStore((s) => s.workspaces.find((w) => w.id === subjectKey(subject)));

chatRemoved.subscribe((chatId) => useTabsStore.getState().removed(chatId));
pathsMoved.subscribe(({ hostId, from, to }) => useTabsStore.getState().moved(hostId, from, to));

/** Load what this device kept of open files; call once the platform is configured. */
export function restoreTabs(): void {
  const raw = platform().storage.getString(KEY);
  if (raw === undefined) return;
  try {
    useTabsStore.setState({ workspaces: decode(JSON.parse(raw)) });
  } catch (err) {
    console.error('stored tabs unreadable, dropped:', (err as Error).message);
    platform().storage.remove(KEY);
  }
}
