import { api } from '@patch/client';
import { useEffect, useState, type JSX } from 'react';

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
const PDF = /\.pdf$/i;

/** An image or PDF has no text to edit: its tab shows it. */
export const isPreviewable = (path: string): boolean => IMAGE.test(path) || PDF.test(path);

type Loaded = { url: string } | { error: string } | null;

/** The file's bytes from the host, shown as a picture or a PDF. */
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
        <iframe src={loaded.url} title={path} />
      ) : (
        <img src={loaded.url} alt={path.slice(path.lastIndexOf('/') + 1)} />
      )}
    </div>
  );
}
