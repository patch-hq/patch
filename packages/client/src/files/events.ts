// Owns the host file events: what changed on a host's disk, what agents are editing, and search results.

import type { Connection } from '../connection/connection.js';
import { useChangesStore } from './changes.js';
import { useDirStore } from './dirStore.js';
import { mountedChanged, useFilesStore } from './fileStore.js';
import { reaskOnHostReturn } from './hostAway.js';
import { useSearchStore } from './searchStore.js';

export function registerFileEvents(conn: Connection): void {
  const files = () => useFilesStore.getState();
  const dirs = () => useDirStore.getState();

  conn.own('patch.host_file_changed', (event) => {
    void files().invalidate(event.hostId, event.path, event.version);
    dirs().invalidate(event.hostId, event.path);
  });
  conn.own('patch.host_file_activity', (event) => {
    const editing = event.state === 'editing';
    const { path, chatId, state, at } = event;
    useChangesStore.getState().note(event.hostId, { path, chatId, state, at });
    files().setAgentEditing(event.hostId, event.path, editing);
    if (!editing) {
      void files().invalidate(event.hostId, event.path);
      dirs().invalidate(event.hostId, event.path);
    }
  });
  conn.own('patch.host_search.result', (event) => useSearchStore.getState().ingest(event));
  conn.own('patch.host_search.done', (event) => useSearchStore.getState().ingest(event));
  reaskOnHostReturn();
  const sayOpen = (hostId: string): void =>
    conn.safeSend({
      type: 'patch.host_files.open',
      hostId,
      paths: files().mounted().get(hostId) ?? [],
    });
  conn.listen(mountedChanged, sayOpen);
  // Events missed while the link was down are not replayed: read what is held again.
  conn.onLink({
    authenticated: () => {
      for (const hostId of files().mounted().keys()) sayOpen(hostId);
      files().refreshAll();
      dirs().refreshAll();
    },
  });
}
