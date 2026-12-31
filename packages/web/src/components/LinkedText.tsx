// Plain text with every address in it a link.
import type { JSX } from 'react';
import { splitLinks } from '@patch/wire';
import { canOpenLink, ContentLink } from './ContentLink.js';

export function LinkedText({ text }: { text: string }): JSX.Element {
  return (
    <>
      {splitLinks(text, canOpenLink).map((seg, i) =>
        seg.href === null ? (
          seg.text
        ) : (
          <ContentLink key={i} className="text-link" href={seg.href}>
            {seg.text}
          </ContentLink>
        ),
      )}
    </>
  );
}
