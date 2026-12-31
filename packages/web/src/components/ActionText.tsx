// A line of text the user is to act on: links open, and a device code is a one-tap copy.

import type { JSX } from 'react';
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { splitActionText } from '@patch/wire';
import { canOpenLink, ContentLink } from './ContentLink.js';

export function ActionText({ text }: { text: string }): JSX.Element {
  return (
    <>
      {splitActionText(text, canOpenLink).map((seg, i) => {
        if (seg.kind === 'link') {
          return (
            <ContentLink
              key={i}
              className="ask-human-link"
              data-testid="ask-human-link"
              href={seg.href}
              target="_blank"
              rel="noreferrer"
            >
              {seg.text}
            </ContentLink>
          );
        }
        if (seg.kind === 'code') return <CopyCode key={i} code={seg.text} />;
        return <span key={i}>{seg.text}</span>;
      })}
    </>
  );
}

function CopyCode({ code }: { code: string }): JSX.Element {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ask-human-code"
      data-testid="ask-human-code"
      data-copied={copied}
      aria-label={`Copy code ${code}`}
      onClick={() => {
        void navigator.clipboard.writeText(code).then(() => setCopied(true));
      }}
    >
      <code>{code}</code>
      {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}
