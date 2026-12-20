import type { AttachmentFile } from '@patch/client';

/** A picked file on the device as the upload takes it. */
export function attachmentFile(file: {
  uri: string;
  name: string;
  mimeType: string;
}): AttachmentFile {
  return { name: file.name, source: { uri: file.uri, mimeType: file.mimeType } };
}
