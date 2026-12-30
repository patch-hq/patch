import { usePlacesStore, useHostName, usePresenceStore, useNavStore } from '@patch/client';
import { Plus, Search, Server } from 'lucide-react';
import type { JSX } from 'react';
import { MenuButton } from '../../components/MenuButton.js';
import { shortcutTitle, useActionGlyphs } from '../../lib/shortcuts.js';
import { useFilesUiStore } from '../filesUiStore.js';
import { ChangedList } from './ChangedList.js';
import { Favourites } from './Favourites.js';
import { FileTree } from './FileTree.js';
import { FolderMenu } from './FolderMenu.js';
import { HostSwitch } from './HostSwitch.js';
import { useExplorerHost, useExplorerRoot } from './useExplorer.js';

/** The path of `root`, every segment a button that roots the tree there; the home folder reads `~`. */
function PathCrumbs({ hostId, root }: { hostId: string; root: string }): JSX.Element {
  const home = usePlacesStore((s) => s.byHost[hostId]?.home);
  const go = (path: string): void => useNavStore.getState().setLocation(hostId, path);
  const underHome =
    home !== undefined && home !== '/' && (root === home || root.startsWith(`${home}/`));
  const base = underHome ? home : '';
  const parts = root.slice(base.length).split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [
    ...(underHome ? [{ label: '~', path: home }] : []),
    ...parts.map((part, i) => ({
      label: part,
      path: `${base}/${parts.slice(0, i + 1).join('/')}`,
    })),
  ];
  return (
    <div className="fx-path" data-testid="tree-path">
      <button type="button" onClick={() => go('/')}>
        /
      </button>
      {crumbs.map((c, i) => (
        <span key={c.path}>
          {i > 0 ? <i>/</i> : null}
          {i === crumbs.length - 1 ? (
            <b data-testid="tree-root">{c.label}</b>
          ) : (
            <button type="button" onClick={() => go(c.path)}>
              {c.label}
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

/** The sidebar in Files mode: host, find, Favourites, recent agent edits, then the tree (spec/14 § Files). */
export function FilesSidebar(): JSX.Element {
  const findGlyphs = useActionGlyphs('quickOpen');
  const hostId = useExplorerHost();
  const root = useExplorerRoot(hostId);
  const hosts = usePresenceStore((s) => s.hosts);
  const hostName = useHostName(hostId ?? '');
  const several = Object.keys(hosts).length > 1;
  return (
    <div className="fx-exp" data-testid="files-sidebar">
      <div className="fx-exp-host">
        {several ? (
          <MenuButton
            triggerProps={{ className: 'fx-host', 'data-testid': 'host-button' }}
            popup="menu"
            popupClassName="fx-menu"
            trigger={
              <>
                <Server size={14} aria-hidden />
                {hostName}
              </>
            }
          >
            {(close) => <HostSwitch onPicked={close} />}
          </MenuButton>
        ) : (
          <span className="fx-host" data-testid="host-label">
            <Server size={14} aria-hidden />
            {hostName}
          </span>
        )}
        <span className="sp" />
        <button
          type="button"
          className="fx-ib"
          title="New file"
          aria-label="New file"
          data-testid="new-file-button"
          onClick={() => useFilesUiStore.getState().askNewFile()}
        >
          <Plus size={16} aria-hidden />
        </button>
        <button
          type="button"
          className="fx-ib"
          title={shortcutTitle('Find a file', findGlyphs)}
          aria-label="Find a file"
          data-testid="find-button"
          onClick={() => useFilesUiStore.getState().setQuickOpen(true)}
        >
          <Search size={15} aria-hidden />
        </button>
      </div>
      {hostId ? <Favourites hostId={hostId} /> : null}
      {hostId ? <ChangedList hostId={hostId} /> : null}
      {hostId && root ? (
        <>
          <div className="fx-exp-root">
            <PathCrumbs hostId={hostId} root={root} />
            <FolderMenu hostId={hostId} root={root} />
          </div>
          <FileTree key={hostId} hostId={hostId} root={root} />
        </>
      ) : null}
    </div>
  );
}
