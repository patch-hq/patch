import { hostNameOf, usePresenceStore } from '@patch/client';
import { ChevronRight } from 'lucide-react';
import type { JSX } from 'react';
import { useFilesUiStore } from './filesUiStore.js';

/** host › folders › file. A folder re-roots the sidebar tree there and switches the sidebar to Files. */
export function FilePathBar({ hostId, path }: { hostId: string; path: string }): JSX.Element {
  const host = usePresenceStore((s) => hostNameOf(s.hosts[hostId], hostId));
  const parts = path.split('/').filter(Boolean);
  return (
    <div className="fx-crumbs" data-testid="file-path">
      <span>{host}</span>
      {parts.map((part, i) => {
        const isFile = i === parts.length - 1;
        return (
          <span key={i} className="fx-crumb">
            <ChevronRight size={12} aria-hidden />
            {isFile ? (
              <b data-testid="file-path-name">{part}</b>
            ) : (
              <span
                data-testid="file-path-folder"
                onClick={() =>
                  useFilesUiStore
                    .getState()
                    .showFolder(hostId, `/${parts.slice(0, i + 1).join('/')}`)
                }
              >
                {part}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
