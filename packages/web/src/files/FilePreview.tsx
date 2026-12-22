import { api } from '@patch/client';
import { Download } from 'lucide-react';
import { useEffect, useState, type JSX } from 'react';

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const PDF = /\.pdf$/i;

/** An image or PDF has no text to edit: its tab shows the picture, or offers the PDF. */
export const isPreviewable = (path: string): boolean => IMAGE.test(path) || PDF.test(path);

type Loaded = { url: string } | { error: string } | null;

/**
 * The file's bytes from the host: a picture is shown, and a PDF is offered to
 * save, since a browser's PDF viewer does not run in a sandboxed frame and
 * nothing a host sends is framed without one.
 */
export function FilePreview({ hostId, path }: { hostId: string; path: string }): JSX.Element {
  const [loaded, setLoaded] = useState<Loaded>(null);
  useEffect(() => {
    let url: string | null = null;
    let live = true;
    setLoaded(null);
    api.hostFileRaw(hostId, path).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setLoaded({ url });
      },
      (err: unknown) =>
        live && setLoaded({ error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [hostId, path]);

  const name = path.slice(path.lastIndexOf('/') + 1);
  if (loaded === null) return <div className="fx-preview" data-testid="file-preview" />;
  if ('error' in loaded) {
    return (
      <div className="fx-preview fx-error" role="alert" data-testid="file-preview-error">
        {loaded.error}
      </div>
    );
  }
  return (
    <div className="fx-preview" data-testid="file-preview">
      {PDF.test(path) ? (
        <a
          className="fx-preview-save"
          href={loaded.url}
          download={name}
          data-testid="file-preview-save"
        >
          <Download size={14} aria-hidden />
          {name}
        </a>
      ) : (
        <img src={loaded.url} alt={name} />
      )}
    </div>
  );
}
