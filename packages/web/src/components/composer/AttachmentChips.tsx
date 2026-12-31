import { FileText, Pencil } from 'lucide-react';
import type { JSX } from 'react';
import { attachmentPreviews, useGallery } from '@patch/client';
import { CloseIcon } from '../icons.js';
import { ImageAnnotator } from '../ImageAnnotator.js';
import { PreviewViewer } from '../preview/PreviewViewer.js';
import type { ComposerAttachments } from './useComposerAttachments.js';
import { ServerFile } from '../ServerFile.js';

/** The attached files as chips, and the preview, markup and sketch overlays opened from them. */
export function AttachmentChips({ att }: { att: ComposerAttachments }): JSX.Element {
  const { annotating, resolving } = att;
  const { gallery, show } = useGallery();
  return (
    <>
      {att.visible.length > 0 ? (
        <div className="composer-attachments" data-testid="composer-attachments">
          {att.visible.map((a) => (
            <div
              key={a.key}
              className={`composer-attachment${resolving || a.status === 'uploading' ? ' uploading' : ''}${a.status === 'failed' ? ' failed' : ''}`}
              data-testid="composer-attachment"
            >
              {a.kind === 'image' && (a.previewUrl ?? a.url) ? (
                <button
                  type="button"
                  className="att-preview"
                  data-testid="composer-attachment-preview"
                  aria-label={`preview ${a.name}`}
                  title="Preview image"
                  onClick={() => show(attachmentPreviews(att.visible), (a.previewUrl ?? a.url)!)}
                >
                  <ServerFile address={a.previewUrl ?? a.url ?? null}>
                    {(src) => <img src={src} alt={a.name} />}
                  </ServerFile>
                </button>
              ) : (
                <FileText size={18} aria-hidden />
              )}
              <span className="att-text">
                <span className="att-name">{a.name}</span>
                {a.status === 'failed' ? (
                  <span className="att-status" data-testid="composer-attachment-not-uploaded">
                    Not uploaded
                  </span>
                ) : null}
              </span>
              {a.status === 'failed' ? (
                <button
                  type="button"
                  className="att-retry"
                  data-testid="composer-attachment-retry"
                  aria-label={`retry ${a.name}`}
                  onClick={() => att.retry(a.key)}
                >
                  Retry
                </button>
              ) : null}
              {a.kind === 'image' && a.file ? (
                <button
                  type="button"
                  className="att-markup"
                  data-testid="composer-attachment-markup"
                  aria-label={`markup ${a.name}`}
                  title="Markup image"
                  onClick={() => att.setAnnotating(a)}
                  disabled={resolving}
                >
                  <Pencil size={14} aria-hidden />
                </button>
              ) : null}
              <button
                type="button"
                className="att-remove"
                data-testid="composer-attachment-remove"
                aria-label={`remove ${a.name}`}
                title="Remove attachment"
                onClick={() => att.remove(a.key)}
                disabled={resolving}
              >
                <CloseIcon size={16} />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {gallery ? <PreviewViewer gallery={gallery} /> : null}
      {annotating?.file ? (
        <ImageAnnotator
          file={annotating.file}
          onCancel={() => att.setAnnotating(null)}
          onDone={(file) => {
            att.replaceFile(annotating.key, file);
            att.setAnnotating(null);
          }}
        />
      ) : null}
      {att.sketching ? (
        <ImageAnnotator
          onCancel={() => att.setSketching(false)}
          onDone={(file) => {
            att.addFiles([file]);
            att.setSketching(false);
          }}
        />
      ) : null}
      <input
        ref={att.fileInputRef}
        type="file"
        multiple
        data-testid="composer-file-input"
        style={{ display: 'none' }}
        onChange={(e) => {
          if (e.target.files) att.addFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </>
  );
}
