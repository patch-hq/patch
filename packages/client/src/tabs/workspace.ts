// The tab model both surfaces share: a workspace is a subject and the tabs shown with it, the subject's tab
// first and permanent. It knows nothing of what a ref is, nor of groups, history, or whose files these are.

export interface Tab<R = unknown> {
  /** Opaque and stable across navigation and moves. */
  id: string;
  ref: R;
}

export interface Workspace<R = unknown, T extends Tab<R> = Tab<R>> {
  id: string;
  subject: R;
  tabs: T[];
  activeId: string;
}

interface Slots {
  tabs: { id: string }[];
  activeId: string;
}

export const newTab = <R>(ref: R, id: string = crypto.randomUUID()): Tab<R> => ({ id, ref });

export function newWorkspace<R>(
  subject: R,
  tab: Tab<R> = newTab(subject),
  id: string = crypto.randomUUID(),
): Workspace<R> {
  return { id, subject, tabs: [tab], activeId: tab.id };
}

/** Insert at `index` (clamped past the subject tab) and make the tab active. */
export function withTab<W extends Slots>(workspace: W, tab: W['tabs'][number], index: number): W {
  const tabs = [...workspace.tabs];
  tabs.splice(Math.max(1, Math.min(index, tabs.length)), 0, tab);
  return { ...workspace, tabs, activeId: tab.id };
}

/** Remove a tab; if it was active the tab that takes its slot (else the previous one) is. */
export function withoutTab<W extends Slots>(workspace: W, tabId: string): W {
  const i = workspace.tabs.findIndex((t) => t.id === tabId);
  const tabs = workspace.tabs.filter((t) => t.id !== tabId);
  const activeId = workspace.activeId === tabId ? (tabs[i] ?? tabs[i - 1])!.id : workspace.activeId;
  return { ...workspace, tabs, activeId };
}
