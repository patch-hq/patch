import type { ButtonHTMLAttributes, JSX } from 'react';
import type { ArtifactTabRef } from '@patch/wire';
import { OpenableButton } from './OpenableLink.js';

/** Opens the tab a `chat.artifact` card names; a card that names none is disabled and says so. */
export function ArtifactOpenButton({
  tab,
  children,
  ...rest
}: { tab: ArtifactTabRef | undefined } & ButtonHTMLAttributes<HTMLButtonElement>): JSX.Element {
  if (!tab) {
    return (
      <button type="button" {...rest} disabled>
        {children}
        <span className="artifact-problem">Cannot open</span>
      </button>
    );
  }
  return (
    <OpenableButton opens={tab} intent="add" {...rest}>
      {children}
    </OpenableButton>
  );
}
