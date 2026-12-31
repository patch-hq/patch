import type { JSX } from 'react';
import { FileText } from 'lucide-react';
import { readPreviews, useGallery } from '@patch/client';
import { fitFiles, type ReadFile, type ReadPreview } from '@patch/wire/rows';
import { PreviewViewer } from '../../../components/preview/PreviewViewer.js';
import { ServerFile } from '../../../components/ServerFile.js';
import { openChatFile } from '../../../files/openFile.js';
import { thumbUrl } from '../../../lib/thumbUrl.js';

/** How many tiles fit the box, and how wide each is drawn (`.read-thumb`). */
const SLOTS = 5;
const TILE_WIDTH = 110;

/** The files a tool box read, as a row of small previews (spec/14 § Main chat panel — Files read). */
export function ReadStrip({
  chatId,
  files,
  onMore,
}: {
  chatId: string;
  files: readonly ReadFile[];
  onMore(): void;
}): JSX.Element | null {
  const { gallery, show } = useGallery();
  if (files.length === 0) return null;
  const { shown, more } = fitFiles(files, SLOTS);
  return (
    <div className="read-strip" data-testid="read-strip">
      {shown.map(({ path, name, preview }) => (
        <button
          key={path}
          type="button"
          className="read-tile"
          data-testid="read-tile"
          data-kind={preview.kind}
          title={path}
          onClick={() =>
            preview.kind === 'image'
              ? show(readPreviews(files), preview.image.src)
              : openChatFile(chatId, path)
          }
        >
          <span className="read-thumb">
            <Thumb preview={preview} />
          </span>
          <span className="read-name">{name}</span>
        </button>
      ))}
      {more > 0 ? (
        <button
          type="button"
          className="read-tile"
          data-testid="read-more"
          aria-label={`${more} more files`}
          onClick={onMore}
        >
          <span className="read-thumb read-more">+{more}</span>
        </button>
      ) : null}
      {gallery ? <PreviewViewer gallery={gallery} /> : null}
    </div>
  );
}

function Thumb({ preview }: { preview: ReadPreview }): JSX.Element | null {
  switch (preview.kind) {
    case 'reading':
      return null;
    case 'image':
      return (
        <ServerFile address={thumbUrl(preview.image.src, TILE_WIDTH)}>
          {(src) => <img src={src} alt="" loading="lazy" decoding="async" />}
        </ServerFile>
      );
    case 'text':
      return (
        <span className="read-text" aria-hidden>
          {preview.text}
        </span>
      );
    case 'file':
      return <FileText size={26} aria-hidden />;
  }
}
