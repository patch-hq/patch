// Recent projects: an entry point to start a new chat in a folder.

import { openRef } from '../lib/open.js';
import { folderBasename } from '../lib/projectLabel.js';
import type { JSX } from 'react';
import { FolderPlus } from 'lucide-react';
import { CloseIcon } from './icons.js';
import { folderLabels } from '@patch/wire';

/**
 * Recent folders (spec/14 § Sidebar → Recent folders, E6). Each row is an entry
 * point to start a new chat in that folder — clicking navigates to the new-chat
 * view with the folder preselected. The × forgets the folder (removes it from
 * the list). Folders whose chats are all archived still appear here.
 */
export function RecentFolders({
  folders,
  shownProjects,
  hostNames,
  onForget,
}: {
  folders: Array<{ key: string; hostId: string; folder: string }>;
  shownProjects: Array<{ folder: string; hostId: string }>;
  hostNames: Record<string, string>;
  onForget: (key: string) => void;
}): JSX.Element | null {
  // Show just the folder NAME; only two recents that share a basename grow a
  // disambiguating parent segment (spec/14 § Recent folders — todo "recent
  // should just show folder name, extra only if needed for disambiguation").
  // A project on another host with the same name also gets the host's name, as
  // in the project headers (spec/04 § Name).
  // Parent segments only separate paths on the SAME host; the host name
  // separates the rest.
  const labels = folders
    .map((f) => {
      const sameHost = folders.filter((o) => o.hostId === f.hostId).map((o) => o.folder);
      return folderLabels(sameHost)[sameHost.indexOf(f.folder)]!;
    })
    .map((label, i) => {
      const { hostId, folder } = folders[i]!;
      const base = folderBasename(folder);
      const ambiguous = [...folders, ...shownProjects].some(
        (g) => g.hostId !== hostId && folderBasename(g.folder) === base,
      );
      return ambiguous ? `${label} (${(hostNames[hostId] ?? hostId).trim()})` : label;
    });
  if (folders.length === 0) return null;
  return (
    <section className="sb-recent-folders" data-testid="recent-folders">
      {/* User-facing copy calls a folder a PROJECT (spec/14 §4b) — the heading is
          "Recent projects", never "Recent folders". */}
      <div className="folder-head">Recent projects</div>
      {folders.map(({ key, hostId, folder }, i) => (
        <div className="recent-folder-row" data-testid={`recent-folder-${folder}`} key={key}>
          <button
            type="button"
            className="recent-folder-start"
            data-testid={`recent-folder-start-${folder}`}
            title={`New chat in ${folder}`}
            onClick={() => openRef({ kind: 'newChat', folder, host: hostId })}
          >
            <FolderPlus size={14} aria-hidden />
            <span className="recent-folder-name">{labels[i]}</span>
          </button>
          <button
            type="button"
            className="recent-folder-forget"
            data-testid={`recent-folder-forget-${folder}`}
            aria-label={`forget folder ${folder}`}
            title="Forget this folder"
            onClick={() => onForget(key)}
          >
            <CloseIcon size={16} />
          </button>
        </div>
      ))}
    </section>
  );
}
