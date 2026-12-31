import type { JSX } from 'react';
import { createContext, useState } from 'react';
import { galleryOf, imagePreview } from '@patch/client';
import type { ToolImageSource } from '@patch/wire';
import { PreviewViewer } from '../../../components/preview/PreviewViewer.js';
import { imageFileName } from '../../../lib/imageFileName.js';
import { thumbUrl } from '../../../lib/thumbUrl.js';
import { ServerFile } from '../../../components/ServerFile.js';

// Which chat's transcript is being drawn, for building blob URLs.
export const BlobChatIdContext = createContext<string | null>(null);

export { formatBytes } from '@patch/wire';

// A tool call/result's image content block, expanded inline.
export function ToolImage({ src, width, height, mediaType }: ToolImageSource): JSX.Element {
  const [open, setOpen] = useState(false);
  // The intrinsic `width`/`height` below are what reserve the picture's box before any of its bytes arrive.
  return (
    <>
      <button
        type="button"
        className="tool-field-img-btn"
        data-testid="tool-field-image"
        aria-label="View image"
        onClick={() => setOpen(true)}
      >
        <ServerFile address={thumbUrl(src)}>
          {(thumb) => (
            <img
              className="tool-field-img"
              src={thumb}
              alt=""
              loading="lazy"
              decoding="async"
              {...(width !== undefined ? { width } : {})}
              {...(height !== undefined ? { height } : {})}
            />
          )}
        </ServerFile>
      </button>
      {open ? (
        <PreviewViewer
          gallery={galleryOf(imagePreview(src, imageFileName(mediaType ?? src)), () =>
            setOpen(false),
          )}
        />
      ) : null}
    </>
  );
}
