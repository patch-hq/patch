// A multipart/form-data body built by hand.
//
// Expo's `fetch` (the global one since SDK 58) only sends form parts that are
// strings or Blobs. React Native's `{ uri, name, type }` file part — what these
// uploads used to hand to `FormData` — is rejected with "Unsupported FormDataPart
// implementation", and React Native's Blob cannot be built from bytes. So the
// body is laid out here, from the file's bytes, and sent as a plain Uint8Array.

import { readFileBytes } from './fileBytes';

interface MultipartFile {
  field: string;
  uri: string;
  name: string;
  mimeType: string;
}

/** A value inside a header's quotes, escaped as browsers do: a `"` or a line break would end the header early. */
function quote(value: string): string {
  return value.replace(/"/g, '%22').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** `fields` as text parts, then each file read off the device as a file part. */
export async function multipartBody(
  fields: Record<string, string>,
  ...files: MultipartFile[]
): Promise<{ body: Uint8Array; contentType: string }> {
  const boundary = `----patch${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  const text = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      text.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"\r\n\r\n`),
      text.encode(value),
      text.encode('\r\n'),
    );
  }
  for (const file of files) {
    parts.push(
      text.encode(
        `--${boundary}\r\n` +
          `Content-Disposition: form-data; name="${quote(file.field)}"; filename="${quote(file.name)}"\r\n` +
          `Content-Type: ${file.mimeType}\r\n\r\n`,
      ),
      await readFileBytes(file.uri),
      text.encode('\r\n'),
    );
  }
  parts.push(text.encode(`--${boundary}--\r\n`));
  return { body: concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}
