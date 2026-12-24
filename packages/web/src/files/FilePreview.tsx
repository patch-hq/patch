import {
  api,
  fileErrorText,
  reworded,
  useHostAway,
  useOnHostBack,
  useScreenLoad,
} from '@patch/client';
import { LoadState } from '../components/LoadState.js';
import { Download } from 'lucide-react';
import { useEffect, type JSX } from 'react';

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const PDF = /\.pdf$/i;

/** An image or PDF has no text to edit: its tab shows the picture, or offers the PDF. */
export const isPreviewable = (path: string): boolean => IMAGE.test(path) || PDF.test(path);

/**
 * The file's bytes from the host: a picture is shown, and a PDF is offered to
 * save, since a browser's PDF viewer does not run in a sandboxed frame and
 * nothing a host sends is framed without one.
 */
export function FilePreview({ hostId, path }: { hostId: string; path: string }): JSX.Element {
  const read = useScreenLoad(`${hostId}\n${path}`, async (signal) => {
    let bytes: Blob;
    try {
      bytes = await api.hostFileRaw(hostId, path);
    } catch (err) {
      throw reworded(err, fileErrorText(err));
    }
    // Closed, or asked again, while the bytes were in flight: nothing is made that nothing would revoke.
    signal.throwIfAborted();
    return URL.createObjectURL(bytes);
  });
  const url = read.value;
  useEffect(() => (url === undefined ? undefined : () => URL.revokeObjectURL(url)), [url]);
  const away = useHostAway(hostId);
  useOnHostBack(hostId, () => void (read.value === undefined && read.retry()));

  const name = path.slice(path.lastIndexOf('/') + 1);
  if (url === undefined) {
    return (
      <div className="fx-preview" data-testid="file-preview">
        <LoadState
          view={read.view}
          failed={{ text: read.error ?? '' }}
          away={away}
          onRetry={() => void read.retry()}
        />
      </div>
    );
  }
  return (
    <div className="fx-preview" data-testid="file-preview">
      {PDF.test(path) ? (
        <a className="fx-preview-save" href={url} download={name} data-testid="file-preview-save">
          <Download size={14} aria-hidden />
          {name}
        </a>
      ) : (
        <img src={url} alt={name} />
      )}
    </div>
  );
}
