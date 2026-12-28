// A subject and the files opened from it, as one screen (spec/15 § Files). The subject's own screen is the
// first tab and stays mounted behind a file, so the transcript, the draft and the folder keep their place;
// each file is a pane beside it, only the active one showing.
//
// Every open file is a WebView, so only the few used last stay alive. The rest are rebuilt from the store
// when their tab is shown again: their text is the files store's and their cursor is kept with the tab.
// Nothing here reads what the first tab streams, so a chat's traffic never redraws a file.

import {
  FIRST_TAB,
  subjectKey,
  useTabsStore,
  useWorkspace,
  type FileRef,
  type Subject,
} from '@patch/client';
import { useFocusEffect } from 'expo-router';
import React from 'react';
import { BackHandler, Keyboard, View } from 'react-native';
import { FilePane } from '../files/FilePane';
import { PaneActiveContext, SubjectContext } from '../../lib/workspace';
import { WorkspaceContext } from './TabRow';

/** File tabs whose page stays alive: the one showing and the ones used just before it. */
export const LIVE_PAGES = 3;

export function WorkspaceHost({
  subject,
  label,
  first,
}: {
  subject: Subject;
  label: string;
  first: React.ReactNode;
}): React.ReactElement {
  const key = subjectKey(subject);
  // One object per subject, so the panes that hold it are not redrawn by a parent that is.
  const held = React.useMemo(() => subject, [key]);
  const workspace = useWorkspace(held);
  const activeId = workspace?.activeId ?? FIRST_TAB;
  const fileShowing = activeId !== FIRST_TAB;

  const used = React.useRef<string[]>([]);
  if (fileShowing) used.current = [activeId, ...used.current.filter((id) => id !== activeId)];
  used.current = used.current
    .filter((id) => workspace?.tabs.some((t) => t.id === id))
    .slice(0, LIVE_PAGES);

  React.useEffect(() => {
    if (fileShowing) Keyboard.dismiss();
  }, [fileShowing]);
  // Only while this screen is the one in front: Open a file and the other tabs have a Back of their own.
  const takeBack = React.useCallback(() => {
    if (!fileShowing) return;
    const press = BackHandler.addEventListener('hardwareBackPress', () => {
      useTabsStore.getState().activate(held, FIRST_TAB);
      return true;
    });
    return () => press.remove();
  }, [fileShowing, held]);
  useFocusEffect(takeBack);

  const view = React.useMemo(() => ({ workspace, label }), [workspace, label]);
  return (
    <SubjectContext.Provider value={held}>
      <WorkspaceContext.Provider value={view}>
        <PaneActiveContext.Provider value={!fileShowing}>
          <View style={{ flex: 1, display: fileShowing ? 'none' : 'flex' }}>{first}</View>
        </PaneActiveContext.Provider>
        {workspace?.tabs
          .filter((t) => used.current.includes(t.id))
          .map((t) => {
            const file = t.ref as FileRef;
            return (
              <FilePane
                key={t.id}
                subject={held}
                tabId={t.id}
                hostId={file.hostId}
                path={file.path}
                line={file.line}
                find={file.find}
                active={t.id === activeId}
              />
            );
          })}
      </WorkspaceContext.Provider>
    </SubjectContext.Provider>
  );
}
