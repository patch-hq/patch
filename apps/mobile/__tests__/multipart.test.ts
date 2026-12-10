// lib/multipart.ts — the upload body. Expo's fetch rejects React Native's
// { uri, name, type } form part, so the body is laid out from the file's bytes;
// what it sends must parse as the multipart form the server expects.

import { describe, it, expect } from 'vitest';
import { multipartBody } from '../src/lib/multipart';
import * as FileSystem from 'expo-file-system';

const setBytes = (FileSystem as unknown as { __setFileBytes: (u: string, b: Uint8Array) => void })
  .__setFileBytes;

async function parse(sent: { body: Uint8Array; contentType: string }): Promise<FormData> {
  return new Response(sent.body as BodyInit, {
    headers: { 'content-type': sent.contentType },
  }).formData();
}

describe('multipartBody', () => {
  it('sends the file with its name and type, and the other fields as text', async () => {
    const png = new Uint8Array([137, 80, 78, 71, 0, 255, 13, 10]);
    setBytes('file:///cache/x.png', png);
    const form = await parse(
      await multipartBody(
        { chatId: 'c1' },
        { field: 'file', uri: 'file:///cache/x.png', name: 'x.png', mimeType: 'image/png' },
      ),
    );
    expect(form.get('chatId')).toBe('c1');
    const file = form.get('file') as File;
    expect(file.name).toBe('x.png');
    expect(file.type).toBe('image/png');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(png);
  });

  it('keeps a quote or line break in a filename from ending the header early', async () => {
    setBytes('file:///cache/y', new Uint8Array([1]));
    const sent = await multipartBody(
      {},
      { field: 'file', uri: 'file:///cache/y', name: 'a"b\r\nX: y.jpg', mimeType: 'image/jpeg' },
    );
    const head = new TextDecoder().decode(sent.body).split('\r\n\r\n')[0]!;
    expect(head).toContain('filename="a%22b%0D%0AX: y.jpg"');
    expect(head.split('\r\n')).toHaveLength(3);
  });

  it('fails when the file cannot be read rather than sending an empty part', async () => {
    await expect(
      multipartBody({}, { field: 'file', uri: 'file:///gone', name: 'g', mimeType: 'image/png' }),
    ).rejects.toThrow(/no such file/);
  });
});
