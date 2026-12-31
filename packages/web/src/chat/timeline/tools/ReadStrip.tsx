import { useState, type JSX } from 'react';
import { FileText } from 'lucide-react';
import { fitFiles, type ReadFile, type ReadPreview } from '@patch/wire/rows';
import { ImageLightbox } from '../../../components/ImageLightbox.js';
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
  const [viewing, setViewing] = useState<string | null>(null);
  if (files.length === 0) return null;
  const { shown, more } = fitFiles(files, SLOTS);
  const images = files.flatMap(({ path, name, preview }) =>
    preview.kind === 'image' ? [{ path, name, src: preview.image.src }] : [],
  );
  const at = images.findIndex((i) => i.path === viewing);
  const image = images[at];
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
          onClick={() => (preview.kind === 'image' ? setViewing(path) : openChatFile(chatId, path))}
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
      {image ? (
        <ImageLightbox
          url={image.src}
          alt={image.name}
          downloadName={image.name}
          onClose={() => setViewing(null)}
          gallery={{
            index: at,
            count: images.length,
            onStep: (d) => setViewing(images[at + d]?.path ?? null),
          }}
        />
      ) : null}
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
