import type { Page } from '@playwright/test';
import { SILERO_VAD_MODEL } from '@patch/wire/silero-vad';

/**
 * Stands in for the Silero VAD model, which the dev harness does not serve: the
 * model's file is a four-byte stub that passes the checksum check, and its
 * worker says a 32 ms window is speech when it is audibly loud. Only the model
 * is replaced; the page's loading, windowing and segmentation run for real.
 */
export async function fakeSilero(page: Page): Promise<void> {
  await page.route('**/app/models/silero_vad.onnx', (r) =>
    r.fulfill({ status: 200, body: Buffer.from('fake') }),
  );
  await page.addInitScript((pinned: string) => {
    const worker = `
      self.onmessage = (e) => {
        const m = e.data;
        if (m.t === 'load') self.postMessage({ t: 'ready' });
        else if (m.t === 'run') {
          let sum = 0;
          for (const s of m.window) sum += (s / 32768) * (s / 32768);
          self.postMessage({ t: 'p', id: m.id, p: Math.sqrt(sum / m.window.length) > 0.02 ? 0.95 : 0.05 });
        }
      };`;
    const Real = window.Worker;
    (window as unknown as { Worker: unknown }).Worker = function (
      url: string | URL,
      o?: WorkerOptions,
    ) {
      return String(url).includes('sileroVadWorker')
        ? new Real(URL.createObjectURL(new Blob([worker], { type: 'text/javascript' })))
        : new Real(url, o);
    };
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = async (alg, data) => {
      if (String(alg).includes('256') && (data as ArrayBuffer).byteLength === 4) {
        return new Uint8Array(pinned.match(/../g)!.map((h) => parseInt(h, 16))).buffer;
      }
      return digest(alg, data);
    };
  }, SILERO_VAD_MODEL.sha256);
}
