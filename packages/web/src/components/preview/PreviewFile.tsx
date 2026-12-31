import { useRef, type JSX } from 'react';
import { FileText } from 'lucide-react';
import type { Preview } from '@patch/client';
import { ArtifactAsk } from '../PageAsk.js';
import { SandboxedFrame } from '../SandboxedFrame.js';

/** A file in the viewer: its page in a sandboxed frame, or for a PDF, which no sandboxed frame can show, the way to open it. */
export function PreviewFile({
  preview,
  src,
}: {
  preview: Preview;
  src: string | undefined;
}): JSX.Element | null {
  const frame = useRef<HTMLIFrameElement>(null);
  if (src === undefined) return null;
  if (preview.kind === 'pdf') {
    return (
      <div className="lightbox-file">
        <FileText size={56} aria-hidden />
        <a
          className="lightbox-open-file"
          href={src}
          target="_blank"
          rel="noreferrer"
          data-testid="lightbox-open-pdf"
          onClick={(e) => e.stopPropagation()}
        >
          Open PDF
        </a>
      </div>
    );
  }
  const isPage = preview.kind === 'page';
  return (
    <div className="lightbox-page" onClick={(e) => e.stopPropagation()}>
      {isPage ? <ArtifactAsk address={preview.url} frameRef={frame} /> : null}
      <SandboxedFrame
        ref={frame}
        data-testid="lightbox-frame"
        src={src}
        label={preview.name}
        {...(isPage ? {} : { scripts: false })}
      />
    </div>
  );
}
