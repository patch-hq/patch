import type { AttachmentFile } from '@patch/client';

/** A picked file as the upload takes it: the original, and the downscaled copy the agent reads when there is one. */
export function attachmentFile(file: File, model?: File): AttachmentFile {
  return {
    name: file.name,
    source: file,
    ...(model ? { model: { name: model.name, source: model } } : {}),
  };
}
