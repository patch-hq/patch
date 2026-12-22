import {
  api,
  fileKey,
  setPinned,
  useChatStore,
  useDirStore,
  usePins,
  usePlacesStore,
} from '@patch/client';
import type { HostFilePlace } from '@patch/wire';
import { ChevronDown, Folder, FolderPlus, X } from 'lucide-react';
import { useState, type JSX } from 'react';
import { MenuButton } from '../../components/MenuButton.js';
import { focusedChatId } from '../../model/select.js';
import { useLayoutStore } from '../../stores/layoutStore.js';
import { useFilesUiStore } from '../filesUiStore.js';
import { normalizeTypedPath, pathErrorText } from '../typedPath.js';
import { HostSwitch } from './HostSwitch.js';

const SUGGESTIONS = 8;

/** Absolute `typed` (a leading `~` is the host's home) split into the folder to list and the name being typed. */
function split(typed: string, home: string): { folder: string; partial: string } {
  const cut = typed.lastIndexOf('/');
  const folder = normalizeTypedPath(typed === '~' ? '~/' : typed.slice(0, cut + 1), home);
  return {
    folder: cut < 0 && typed !== '~' ? '/' : (folder ?? '/'),
    partial: typed.slice(cut + 1),
  };
}

function GoToFolder({
  hostId,
  home,
  done,
}: {
  hostId: string;
  home: string;
  done: () => void;
}): JSX.Element {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { folder, partial } = split(typed, home);
  const listed = useDirStore((s) => s.lists[fileKey(hostId, folder)]);
  const names = (listed?.entries ?? [])
    .filter((e) => e.type === 'dir' && e.name.toLowerCase().startsWith(partial.toLowerCase()))
    .slice(0, SUGGESTIONS);
  const go = (path: string): void => {
    useFilesUiStore.getState().showFolder(hostId, path);
    done();
  };
  return (
    <div>
      <input
        className="fx-goto"
        data-testid="goto-folder"
        placeholder="Go to folder"
        value={typed}
        autoFocus
        onChange={(e) => {
          setTyped(e.target.value);
          setError(null);
          const next = split(e.target.value, home).folder;
          if (e.target.value.includes('/')) void useDirStore.getState().list(hostId, next);
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || typed === '') return;
          const target = normalizeTypedPath(typed, home);
          if (target === null) {
            setError('Type an absolute path, or one starting with ~');
            return;
          }
          void api.hostFilesList(hostId, target).then(
            () => go(target),
            (err: unknown) => setError(pathErrorText(err)),
          );
        }}
      />
      {error ? (
        <div className="fx-menu-sec" role="alert" data-testid="goto-error">
          {error}
        </div>
      ) : null}
      {names.map((e) => (
        <button
          key={e.name}
          type="button"
          className="it"
          data-testid="goto-suggestion"
          onClick={() => go(`${folder === '/' ? '' : folder}/${e.name}`)}
        >
          <Folder size={14} aria-hidden />
          {e.name}
        </button>
      ))}
    </div>
  );
}

const NO_PLACES: readonly HostFilePlace[] = [];

/** Beside the path: go to a folder, This chat, Places and pins, Hosts. */
export function FolderMenu({ hostId, root }: { hostId: string; root: string }): JSX.Element {
  const home = usePlacesStore((s) => s.byHost[hostId]?.home ?? '/');
  const places = usePlacesStore((s) => s.byHost[hostId]?.places ?? NO_PLACES);
  const pins = usePins(hostId);
  const chat = useChatStore((s) => {
    const id = focusedChatId(useLayoutStore.getState());
    return id ? s.chats[id] : undefined;
  });
  const pinned = pins.includes(root);
  const show = (path: string, close: () => void, host = hostId): void => {
    useFilesUiStore.getState().showFolder(host, path);
    close();
  };
  return (
    <MenuButton
      triggerProps={{
        className: 'fx-ib',
        'data-testid': 'folder-menu',
        'aria-label': 'Go to a folder or place',
      }}
      popup="dialog"
      align="end"
      popupClassName="fx-menu"
      popupTestId="folder-menu-panel"
      trigger={<ChevronDown size={15} aria-hidden />}
    >
      {(close) => (
        <>
          <GoToFolder hostId={hostId} home={home} done={close} />
          {chat?.folder && chat.hostId ? (
            <>
              <div className="fx-menu-sec">This chat</div>
              <button
                type="button"
                className="it"
                data-testid="menu-this-chat"
                onClick={() => show(chat.folder, close, chat.hostId)}
              >
                <Folder size={14} aria-hidden />
                {chat.folder.slice(chat.folder.lastIndexOf('/') + 1)}
                <span className="p">{chat.folder}</span>
              </button>
            </>
          ) : null}
          <div className="fx-menu-sec">Places</div>
          {places.map((p) => (
            <button
              key={p.path}
              type="button"
              className="it"
              data-testid="menu-place"
              onClick={() => show(p.path, close)}
            >
              <Folder size={14} aria-hidden />
              {p.label}
              <span className="p">{p.path}</span>
            </button>
          ))}
          {pins.map((path) => (
            <div key={path} className="it" data-testid="menu-pin">
              <button type="button" className="it" onClick={() => show(path, close)}>
                <Folder size={14} aria-hidden />
                {path.slice(path.lastIndexOf('/') + 1)}
              </button>
              <button
                type="button"
                aria-label={`Remove ${path} from places`}
                onClick={() => void setPinned(hostId, path, false)}
              >
                <X size={12} aria-hidden />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="it add"
            data-testid="menu-pin-toggle"
            onClick={() => void setPinned(hostId, root, !pinned)}
          >
            <FolderPlus size={14} aria-hidden />
            {pinned ? 'Remove this folder from places' : 'Add this folder to places'}
          </button>
          <div className="fx-menu-sec">Hosts</div>
          <HostSwitch onPicked={close} />
        </>
      )}
    </MenuButton>
  );
}
