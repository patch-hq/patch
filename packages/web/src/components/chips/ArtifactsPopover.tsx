import type { JSX } from 'react';
import { LayoutTemplate, PenLine, X } from 'lucide-react';
import type { ArtifactRef } from '@patch/wire';
import { formatClock } from '../../lib/formatDateTime.js';
import { ArtifactOpenButton } from '../ArtifactOpenButton.js';
import { Paged } from './Paged.js';

/** Every artifact and pad the chat has, newest first. */
export function ArtifactsPopover({
  artifacts,
  onArchive,
}: {
  artifacts: readonly ArtifactRef[];
  onArchive: (artifactId: string) => void;
}): JSX.Element {
  return (
    <Paged
      items={artifacts}
      render={(a) => (
        <div key={a.artifactId} className="prow">
          <ArtifactOpenButton
            tab={a.ref}
            className="prow-main"
            data-testid="artifact-row"
            title={a.path}
          >
            {a.ref?.kind === 'pad' ? (
              <PenLine size={14} aria-hidden />
            ) : (
              <LayoutTemplate size={14} aria-hidden />
            )}
            <span className="pn">{a.title}</span>
            <span className="pt">{formatClock(a.at)}</span>
          </ArtifactOpenButton>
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
