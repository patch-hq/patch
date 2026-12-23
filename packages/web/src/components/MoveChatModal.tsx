// Move a chat to another host, or to another folder on its own (spec/04 §
// Moving to another host, spec/14 § Chat header). Pick the host, then the
// folder the new chat will run in there — offered from that host's own
// folders, the one with the same name as the chat's current folder chosen
// first, else the first it offers — or type a path. Moving starts a new chat
// there, linked to this one: the server drafts it and it opens on the new-chat
// screen with its first message ready to read, edit and send. Nothing is
// copied and this chat stays as it is. A refusal keeps the dialog open with
// the reason.

import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { defaultMoveFolder } from '@patch/wire';
import { api } from '../api/rest.js';
import {
  type ChatRow,
  hostNameOf,
  useHostName,
  usePresenceStore,
  adoptLinkedDraft,
  linkedChatError,
} from '@patch/client';
import { Modal } from './Modal.js';
import { openPath } from '../lib/open.js';

export function MoveChatModal({
  row,
  onClose,
}: {
  row: ChatRow;
  onClose: () => void;
}): JSX.Element {
  const hosts = usePresenceStore((s) => s.hosts);
  const targets = useMemo(
    () =>
      Object.values(hosts)
        .flatMap((h) => {
          const name = hostNameOf(h);
          return name === null ? [] : [{ ...h, name }];
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    [hosts, row.hostId],
  );
  // Another machine is offered first; this chat's own machine is a target too
  // (a move to another folder on it), chosen only when it is the one online.
  const [hostId, setHostId] = useState<string | null>(
    () =>
      (targets.find((h) => h.online && h.hostId !== row.hostId) ?? targets.find((h) => h.online))
        ?.hostId ?? null,
  );
  const folders = useMemo(() => {
    const f = hostId ? hosts[hostId]?.folders : null;
    const all = [...new Set([...(f?.roots ?? []), ...(f?.recent ?? [])])];
    // On its own machine the folder it already runs in is not a place to move to.
    return hostId === row.hostId ? all.filter((x) => x !== row.folder) : all;
  }, [hosts, hostId, row.hostId, row.folder]);
  const currentName = useHostName(row.hostId);
  const ownFolder = hostId ? hosts[hostId]?.host?.chatFolders?.[row.chatId] : undefined;
  const [folder, setFolder] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  // `folders` is rebuilt on every presence update, so effects key on its content
  // and read it through a ref: an unrelated update must not rewrite the field.
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const foldersKey = folders.join('\n');
  const typed = useRef(false);

  // A new host offers its own folder — never the path typed for another one.
  useEffect(() => {
    typed.current = false;
    setFolder(defaultMoveFolder(row.folder, foldersRef.current, ownFolder) ?? '');
    setError(null);
  }, [hostId, row.folder, ownFolder]);

  // A folder list that arrives or changes refines the offer, until someone types.
  useEffect(() => {
    if (!typed.current)
      setFolder(defaultMoveFolder(row.folder, foldersRef.current, ownFolder) ?? '');
  }, [foldersKey, row.folder, ownFolder]);

  async function move(): Promise<void> {
    if (!hostId || folder.trim().length === 0) return;
    setMoving(true);
    setError(null);
    try {
      const { draft } = await api.moveChat(row.chatId, hostId, folder.trim());
      onClose();
      openPath(adoptLinkedDraft(draft));
    } catch (e) {
      setError(linkedChatError(e));
    } finally {
      setMoving(false);
    }
  }

  return (
    <Modal
      testId="move-chat-modal"
      label="Move chat"
      className="modal-card move-chat-modal"
      onClose={moving ? null : onClose}
    >
      <h2 className="modal-title">Move chat</h2>
      <p className="modal-message move-chat-from" data-testid="move-chat-from">
        {currentName === null ? row.folder : `${currentName} · ${row.folder}`}
      </p>
      <div className="move-chat-hosts" role="radiogroup" aria-label="Host">
        {targets.map((h) => (
          <button
            key={h.hostId}
            type="button"
            role="radio"
            aria-checked={hostId === h.hostId}
            className={`chip${hostId === h.hostId ? ' selected' : ''}`}
            data-testid={`move-chat-host-${h.hostId}`}
            disabled={!h.online || moving}
            onClick={() => setHostId(h.hostId)}
          >
            {h.name}
            {h.hostId === row.hostId ? (
              <span className="move-chat-offline"> · this machine</span>
            ) : null}
            {h.online ? null : <span className="move-chat-offline"> · offline</span>}
          </button>
        ))}
      </div>
      {targets.length === 0 ? (
        <p className="modal-message" data-testid="move-chat-no-hosts">
          No other host
        </p>
      ) : null}
      <input
        className="field"
        data-testid="move-chat-folder"
        type="text"
        list="move-chat-folders"
        value={folder}
        placeholder="Folder on that host"
        aria-label="Folder"
        disabled={!hostId || moving}
        onChange={(e) => {
          typed.current = true;
          setFolder(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          void move();
        }}
      />
      <datalist id="move-chat-folders">
        {folders.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      {error ? (
        <p className="move-chat-error" data-testid="move-chat-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="modal-actions">
        <button
          type="button"
          className="btn btn-lg"
          data-testid="move-chat-cancel"
          disabled={moving}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-lg btn-primary"
          data-testid="move-chat-confirm"
          disabled={!hostId || folder.trim().length === 0 || moving}
          onClick={() => void move()}
        >
          {moving ? 'Moving…' : 'Move'}
        </button>
      </div>
    </Modal>
  );
}
