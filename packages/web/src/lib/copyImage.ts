// Copy the image at `url` to the system clipboard as an image. The async
// clipboard only accepts image/png, so any other format is redrawn to a PNG
// first. In the desktop shell the write goes through its native clipboard
// (the async clipboard rejects image writes there). The URL is fetched (not
// read off the <img>); a server file is asked for with the surface's
// credential. NO FALLBACK: every failure rejects.

import { requestResponse } from '@patch/client';
import { getDesktopBridge } from './desktopBridge.js';
import { serverUrl } from '../lib/serverOrigin.js';

async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d canvas to convert the image to PNG');
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('PNG conversion failed'))),
        'image/png',
      ),
    );
  } finally {
    bitmap.close();
  }
}

export async function copyImageToClipboard(url: string): Promise<void> {
  const res = url.startsWith('/api/') ? await requestResponse(url) : await fetch(serverUrl(url));
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  const png = await toPng(await res.blob());
  const bridge = getDesktopBridge();
  if (bridge?.copyImagePng) {
    await bridge.copyImagePng(new Uint8Array(await png.arrayBuffer()));
    return;
  }
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}
