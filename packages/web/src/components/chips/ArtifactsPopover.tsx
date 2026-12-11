import type { JSX } from 'react';
import { LayoutTemplate, X } from 'lucide-react';
import type { ArtifactRef } from '@patch/wire';
import { artifactRef } from '../../lib/artifactRef.js';
import { formatClock } from '../../lib/formatDateTime.js';
import { OpenableButton } from '../OpenableLink.js';
import { Paged } from './Paged.js';

/** Every artifact the chat has published, newest first. */
export function ArtifactsPopover({
  chatId,
  artifacts,
  onArchive,
}: {
  chatId: string;
  artifacts: readonly ArtifactRef[];
  onArchive: (artifactId: string) => void;
}): JSX.Element {
  return (
    <Paged
      items={artifacts}
      render={(a) => (
        <div key={a.artifactId} className="prow">
          <OpenableButton
            opens={artifactRef(a.url, chatId)}
            intent="side"
            className="prow-main"
            data-testid="artifact-row"
            title={a.path}
          >
            <LayoutTemplate size={14} aria-hidden />
            <span className="pn">{a.title}</span>
            <span className="pt">{formatClock(a.at)}</span>
          </OpenableButton>
          <button
            type="button"
            className="prow-action"
            data-testid="artifact-archive"
            aria-label={`Archive ${a.title}`}
            title="Archive"
            onClick={() => onArchive(a.artifactId)}
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
    />
  );
}
