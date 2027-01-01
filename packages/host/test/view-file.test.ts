// view_file — the host side of Patch's "show this to the user" tool
// (spec/14-design-web.md § Tool calls).
//
// POST /internal/view_file reads an image or HTML file from the chat folder,
// wraps it as a page, hands it to the server (injected publish hook) and
// returns a SMALL ack. Two properties matter and are asserted throughout:
//
//   1. The file's bytes never appear in the response. That is the whole point
//      of the tool — Read feeds Claude, view_file feeds the screen.
//   2. Unlike patch_artifact it stamps NO `chat.artifact` card; the result
//      renders inline where the call happened.
//
// NO FALLBACK: unknown chat, unsupported extension, missing
// file, oversize and a failed publish are all loud errors that publish nothing.

import { describe, it, expect } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import pino from 'pino';
import type { WireEvent } from '@patch/wire';
import { Daemon } from '../src/chatRunner.js';
import { buildControl } from '../src/control/app.js';
import { testControlDeps, chatAuth } from './helpers/controlDeps.js';
import { testGate } from './helpers/gate.js';
import { createMetaStore } from '../src/meta.js';
import { createMockSdkBackend } from '../src/providers/claude/mock.js';
import {
  MAX_VIEW_IMAGE_BYTES,
  MAX_VIEW_PDF_BYTES,
  MAX_VIEW_VIDEO_BYTES,
  MAX_VIEW_FILE_BYTES,
} from '../src/artifacts.js';
import { fakeAccountService, withAvailability } from '../src/testingAccountService.js';

const LOCAL_KEY = 'local-secret';
const silent = pino({ level: 'silent' });

/** A real 1x1 PNG, so the wrapper is exercised on genuine binary bytes. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** A minimal-but-real one-page PDF (no fonts/xref niceties Chromium doesn't
 * need to embed a data URI), so the wrapper is exercised on genuine bytes. */
const PDF_MINIMAL = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 100 100]>>endobj\n' +
    'trailer<</Root 1 0 R>>',
  'utf8',
);

interface PublishCall {
  chatId: string;
  artifactId: string;
  title: string;
  path: string;
  html?: string;
  raw?: { contentType: string; base64: string; filename?: string };
}

async function setup(
  opts: {
    publishFails?: boolean;
    noPublisher?: boolean;
    person?: 'approve' | 'deny';
    /** What happens between the person's yes and the work it allows. */
    meanwhile?: () => void;
  } = {},
) {
  const gate = testGate(opts.person);
  const home = mkdtempSync(join(tmpdir(), 'patch-viewfile-'));
  const folder = mkdtempSync(join(tmpdir(), 'patch-viewfile-folder-'));
  mkdirSync(folder, { recursive: true });
  const events: WireEvent[] = [];
  const daemon = new Daemon({
    hostId: 'd1',
    metaStore: createMetaStore(home),
    sdkBackend: createMockSdkBackend(),
    ...withAvailability(fakeAccountService()),
    emit: (e) => events.push(e),
    logger: silent,
    now: () => 1_700_000_000_000,
  });
  const chatId = await daemon.spawner.spawn({ folder, prompt: 'hi' });
  await new Promise((r) => setTimeout(r, 20));
  const published: PublishCall[] = [];
  const app = await buildControl(
    testControlDeps({
      localKey: LOCAL_KEY,
      daemon,
      gate: {
        ...gate,
        run: (id, work) =>
          gate.run(id, {
            ...work,
            run: () => {
              opts.meanwhile?.();
              return work.run();
            },
          }),
      },
      ...(opts.noPublisher
        ? {}
        : {
            publishArtifact: async (req: PublishCall) => {
              published.push(req);
              if (opts.publishFails) throw new Error('host link offline');
              return { url: `/api/chats/${req.chatId}/artifact/${req.artifactId}` };
            },
          }),
    }),
  );
  return { app, daemon, chatId, folder, events, published, asked: gate.asked };
}

describe('POST /internal/view_file (view_file)', () => {
  it('gives a file rewritten at the same path a new URL, and the same content the same URL', async () => {
    const { app, chatId, folder } = await setup();
    try {
      const show = async (): Promise<string> => {
        const res = await app.inject({
          method: 'POST',
          url: '/internal/view_file',
          headers: chatAuth(chatId),
          payload: { file_path: 'shot.png' },
        });
        expect(res.statusCode).toBe(200);
        return (res.json() as { url: string }).url;
      };
      writeFileSync(join(folder, 'shot.png'), PNG_1X1);
      const first = await show();
      expect(await show()).toBe(first);
      writeFileSync(join(folder, 'shot.png'), Buffer.concat([PNG_1X1, Buffer.from([0])]));
      expect(await show()).not.toBe(first);
    } finally {
      await app.close();
    }
  });

  it('publishes an image raw, with its own content-type, and returns an ack WITHOUT the bytes', async () => {
    const { app, chatId, folder, events, published } = await setup();
    try {
      writeFileSync(join(folder, 'shot.png'), PNG_1X1);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'shot.png' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { ok: boolean; kind: string; url: string; name: string };
      expect(body.ok).toBe(true);
      expect(body.kind).toBe('image');
      expect(body.name).toBe('shot.png');
      expect(body.url).toMatch(/^\/api\/chats\/.+\/artifact\/[0-9a-f]+$/);

      // The whole point: the image never enters the model's context. The ack
      // is small and carries no base64 whatsoever.
      const ackBody = res.body;
      expect(ackBody).not.toContain(PNG_1X1.toString('base64'));
      expect(ackBody.length).toBeLessThan(400);

      // Published RAW, not wrapped in an HTML page: an `<img src>` needs to
      // decode real image bytes at that URL, not an HTML document embedding
      // them as a data URI (spec/14 § Viewing files).
      expect(published).toHaveLength(1);
      expect(published[0]!.html).toBeUndefined();
      expect(published[0]!.raw).toEqual({
        contentType: 'image/png',
        base64: PNG_1X1.toString('base64'),
        filename: 'shot.png',
      });

      // Unlike patch_artifact, no card is stamped into the stream.
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('publishes a PDF raw as application/pdf, not wrapped in a page', async () => {
    const { app, chatId, folder, events, published } = await setup();
    try {
      writeFileSync(join(folder, 'invoice.pdf'), PDF_MINIMAL);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'invoice.pdf' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { ok: boolean; kind: string; url: string; name: string };
      expect(body.ok).toBe(true);
      expect(body.kind).toBe('pdf');
      expect(body.name).toBe('invoice.pdf');

      // The bytes never enter the ack — same guarantee as an image.
      expect(res.body).not.toContain(PDF_MINIMAL.toString('base64'));

      expect(published).toHaveLength(1);
      // Raw bytes: a wrapper page is always sandboxed, and the browser's PDF
      // viewer will not start inside a sandboxed frame (grey box).
      expect(published[0]!.html).toBeUndefined();
      expect(published[0]!.raw).toEqual({
        contentType: 'application/pdf',
        base64: PDF_MINIMAL.toString('base64'),
        filename: 'invoice.pdf',
      });
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('publishes audio raw with its own content-type so the chat can play it', async () => {
    const { app, chatId, folder, events, published } = await setup();
    try {
      const mp3 = Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]);
      writeFileSync(join(folder, 'clip.mp3'), mp3);
      writeFileSync(join(folder, 'tone.wav'), mp3);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'clip.mp3' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { kind: string; name: string };
      expect(body.kind).toBe('audio');
      expect(body.name).toBe('clip.mp3');
      expect(res.body).not.toContain(mp3.toString('base64'));
      expect(published[0]!.html).toBeUndefined();
      expect(published[0]!.raw).toEqual({
        contentType: 'audio/mpeg',
        base64: mp3.toString('base64'),
        filename: 'clip.mp3',
      });

      const wav = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'tone.wav' },
      });
      expect(wav.statusCode).toBe(200);
      expect(published[1]!.raw!.contentType).toBe('audio/wav');
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('publishes an mp4 raw as video/mp4 and acks kind video with its size', async () => {
    const { app, chatId, folder, events, published } = await setup();
    try {
      const mp4 = Buffer.from('000000186674797069736f6d0000020069736f6d', 'hex');
      writeFileSync(join(folder, 'clip.mp4'), mp4);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'clip.mp4' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { kind: string; name: string; size: number };
      expect(body.kind).toBe('video');
      expect(body.name).toBe('clip.mp4');
      expect(body.size).toBe(mp4.length);
      expect(res.body).not.toContain(mp4.toString('base64'));
      expect(published).toHaveLength(1);
      expect(published[0]!.html).toBeUndefined();
      expect(published[0]!.raw).toEqual({
        contentType: 'video/mp4',
        base64: mp4.toString('base64'),
        filename: 'clip.mp4',
      });
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('rejects an oversize video', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'huge.mp4'), Buffer.alloc(MAX_VIEW_VIDEO_BYTES + 1, 1));
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'huge.mp4' },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { message: string }).message).toContain('limit');
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('rejects an oversize PDF rather than publishing a page that will bounce', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'huge.pdf'), Buffer.alloc(MAX_VIEW_PDF_BYTES + 1, 1));
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'huge.pdf' },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { message: string }).message).toContain('limit');
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('publishes an HTML file as a live page', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'plants.html'), '<h1>West Point</h1>', 'utf8');
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'plants.html' },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { kind: string }).kind).toBe('html');
      expect(published[0]!.html).toContain('<h1>West Point</h1>');
      expect(published[0]!.html.toLowerCase()).toContain('<html');
    } finally {
      await app.close();
    }
  });

  it("accepts a tool result a restricted process saved in the chat's own dir", async () => {
    const { app, daemon, chatId } = await setup();
    try {
      const restricted = daemon.chatFileRoots(chatId)!.extraRoots[1]!;
      expect(restricted.endsWith(join(chatId, 'claude-restricted'))).toBe(true);
      const results = join(restricted, 'b0', 'projects', 'p', 's', 'tool-results');
      mkdirSync(results, { recursive: true });
      writeFileSync(join(results, 'out.png'), PNG_1X1);
      const ok = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: join(results, 'out.png') },
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("accepts a file under the chat's own config dir, but not a sibling chat's", async () => {
    const { app, daemon, chatId } = await setup();
    try {
      const configDir = daemon.chatFileRoots(chatId)!.extraRoots[0]!;
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, 'scratch.png'), PNG_1X1);
      const ok = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: join(configDir, 'scratch.png') },
      });
      expect(ok.statusCode).toBe(200);
      expect((ok.json() as { name: string }).name).toBe('scratch.png');

      const sibling = join(dirname(configDir), '..', 'other-chat', 'claude');
      mkdirSync(sibling, { recursive: true });
      writeFileSync(join(sibling, 'x.png'), PNG_1X1);
      const bad = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: join(sibling, 'x.png') },
      });
      expect(bad.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('accepts an ABSOLUTE path inside the chat folder', async () => {
    const { app, chatId, folder } = await setup();
    try {
      writeFileSync(join(folder, 'abs.png'), PNG_1X1);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: join(folder, 'abs.png') },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { name: string }).name).toBe('abs.png');
    } finally {
      await app.close();
    }
  });

  it('gives the same URL when the same file is viewed twice', async () => {
    const { app, chatId, folder } = await setup();
    try {
      writeFileSync(join(folder, 'same.png'), PNG_1X1);
      const view = () =>
        app.inject({
          method: 'POST',
          url: '/internal/view_file',
          headers: chatAuth(chatId),
          payload: { file_path: 'same.png' },
        });
      const a = await view();
      const b = await view();
      expect((a.json() as { url: string }).url).toBe((b.json() as { url: string }).url);
    } finally {
      await app.close();
    }
  });

  // Viewing a page must not clobber the artifact card published from the same
  // file — the two ids are namespaced apart.
  it('does not collide with patch_artifact on the same path', async () => {
    const { app, chatId, folder } = await setup();
    try {
      writeFileSync(join(folder, 'both.html'), '<p>x</p>', 'utf8');
      const viewed = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'both.html' },
      });
      const published = await app.inject({
        method: 'POST',
        url: '/internal/artifact',
        headers: chatAuth(chatId),
        payload: { path: 'both.html' },
      });
      expect((viewed.json() as { url: string }).url).not.toBe(
        (published.json() as { url: string }).url,
      );
    } finally {
      await app.close();
    }
  });

  it('asks about a path that climbs out of the chat folder', async () => {
    const { app, chatId, folder, published, asked } = await setup();
    try {
      const outside = `${folder}-beside.png`;
      writeFileSync(outside, PNG_1X1);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: `../${basename(outside)}` },
      });
      expect(res.statusCode).toBe(403);
      expect(asked.map(({ uses }) => uses[0]?.subject)).toEqual([
        { computer: 'd1', op: 'read', path: realpathSync(outside) },
      ]);
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('publishes a Word document raw as a downloadable file, with its filename', async () => {
    const { app, chatId, folder, events, published } = await setup();
    try {
      const docx = Buffer.from('PK\u0003\u0004fake-docx-bytes', 'binary');
      writeFileSync(join(folder, 'Report Q3.docx'), docx);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'Report Q3.docx' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { kind: string; name: string; size?: number };
      expect(body.kind).toBe('file');
      expect(body.name).toBe('Report Q3.docx');
      expect(body.size).toBe(docx.length);
      expect(res.body).not.toContain(docx.toString('base64'));
      expect(published).toHaveLength(1);
      expect(published[0]!.html).toBeUndefined();
      expect(published[0]!.raw).toEqual({
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        base64: docx.toString('base64'),
        filename: 'Report Q3.docx',
      });
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it.each(['sheet.xlsx', 'deck.pptx', 'data.csv', 'notes.txt', 'bundle.zip'])(
    'treats %s as a downloadable file',
    async (name) => {
      const { app, chatId, folder, published } = await setup();
      try {
        writeFileSync(join(folder, name), 'x', 'utf8');
        const res = await app.inject({
          method: 'POST',
          url: '/internal/view_file',
          headers: chatAuth(chatId),
          payload: { file_path: name },
        });
        expect(res.statusCode).toBe(200);
        expect((res.json() as { kind: string }).kind).toBe('file');
        expect(published[0]!.raw!.filename).toBe(name);
        // Text files also get a preview page, published second.
        expect(published.length).toBe(['data.csv', 'notes.txt'].includes(name) ? 2 : 1);
      } finally {
        await app.close();
      }
    },
  );

  it('renders a markdown preview with a source toggle and drops raw html', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(
        join(folder, 'spec.md'),
        '# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[x](https://example.com) <script>alert(1)</script>',
        'utf8',
      );
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'spec.md' },
      });
      expect(res.statusCode).toBe(200);
      const html = published[1]!.html;
      expect(html).toContain('<h1>Title</h1>');
      expect(html).toContain('<table>');
      expect(html).toContain('<a href="https://example.com">x</a>');
      expect(html).toContain('id="md-s"');
      expect(html).not.toContain('<script>');
    } finally {
      await app.close();
    }
  });

  it('publishes an escaped text preview next to a text file, and reports absPath', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'notes.txt'), '<b>hi</b> & bye', 'utf8');
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'notes.txt' },
      });
      const body = res.json() as { url: string; previewUrl?: string; absPath: string };
      expect(body.absPath).toBe(join(folder, 'notes.txt'));
      expect(body.previewUrl).toMatch(/^\/api\/chats\/.+\/artifact\/[0-9a-f]+$/);
      expect(body.previewUrl).not.toBe(body.url);
      expect(published[1]!.html).toContain('&lt;b&gt;hi&lt;/b&gt; &amp; bye');
      expect(published[1]!.html).not.toContain('<b>hi</b>');
    } finally {
      await app.close();
    }
  });

  it('says why a Word file has no preview when it cannot be converted', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'broken.docx'), 'not a zip', 'utf8');
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'broken.docx' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { previewUrl?: string; previewError?: string };
      expect(body.previewUrl).toBeUndefined();
      expect(body.previewError).toBeTruthy();
      expect(published).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('rejects an oversize downloadable file', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'big.docx'), Buffer.alloc(MAX_VIEW_FILE_BYTES + 1));
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'big.docx' },
      });
      expect(res.statusCode).toBe(400);
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('rejects a file type it cannot show, naming Read as the alternative', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'tool.exe'), 'hello', 'utf8');
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'tool.exe' },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { message: string }).message).toContain('Read');
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('404s a missing file', async () => {
    const { app, chatId, published } = await setup();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'nope.png' },
      });
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: string }).error).toBe('view_file_not_found');
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('404s an unknown chat', async () => {
    const { app } = await setup();
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth('nope'),
        payload: { file_path: 'a.png' },
      });
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: string }).error).toBe('chat_not_found');
    } finally {
      await app.close();
    }
  });

  // base64 inflates by 4/3, so an image near the artifact ceiling would produce
  // a page the server refuses. Caught here, on the SOURCE, with the real limit.
  it('accepts a 3.25 MB screenshot (the old 1.4 MB limit refused it)', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'map.png'), Buffer.concat([PNG_1X1, Buffer.alloc(3_254_449, 1)]));
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'map.png' },
      });
      expect(res.statusCode).toBe(200);
      expect(published).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('rejects an oversize image rather than publishing a page that will bounce', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'huge.png'), Buffer.alloc(MAX_VIEW_IMAGE_BYTES + 1, 1));
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'huge.png' },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { message: string }).message).toContain('limit');
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('surfaces a publish failure instead of returning a URL that 404s', async () => {
    const { app, chatId, folder, events } = await setup({ publishFails: true });
    try {
      writeFileSync(join(folder, 'x.png'), PNG_1X1);
      const res = await app.inject({
        method: 'POST',
        url: '/internal/view_file',
        headers: chatAuth(chatId),
        payload: { file_path: 'x.png' },
      });
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: string }).error).toBe('view_file_publish_failed');
      expect(events.find((e) => e.type === 'chat.artifact')).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});

describe('POST /internal/link_file (link_file)', () => {
  const post = (app: Awaited<ReturnType<typeof setup>>['app'], caller: string, payload: object) =>
    app.inject({ method: 'POST', url: '/internal/link_file', headers: chatAuth(caller), payload });

  it('acks a file outside the chat folder with its absolute path once a person allows it, publishing nothing', async () => {
    const { app, chatId, published } = await setup({ person: 'approve' });
    try {
      const elsewhere = mkdtempSync(join(tmpdir(), 'patch-linkfile-elsewhere-'));
      writeFileSync(join(elsewhere, 'plan.xlsx'), 'abc');
      const res = await post(app, chatId, {
        file_path: join(elsewhere, 'plan.xlsx'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        ok: true,
        linked: true,
        kind: 'link',
        name: 'plan.xlsx',
        absPath: join(elsewhere, 'plan.xlsx'),
        isDirectory: false,
        size: 3,
      });
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it.each(['approve', 'deny'] as const)(
    'publishes what is in a file outside the chat folder only when a person allows it: %s',
    async (person) => {
      const { app, chatId, published, asked } = await setup({ person });
      try {
        const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'patch-linkfile-private-')));
        const file = join(elsewhere, 'private.md');
        writeFileSync(file, '# secret');
        symlinkSync(file, join(elsewhere, 'plain.md'));
        const res = await post(app, chatId, { file_path: join(elsewhere, 'plain.md') });
        expect(asked.map(({ uses }) => uses)).toEqual([
          [{ action: 'computer.files', subject: { computer: 'd1', op: 'read', path: file } }],
        ]);
        expect(res.statusCode).toBe(person === 'approve' ? 200 : 403);
        expect(published).toHaveLength(person === 'approve' ? 1 : 0);
      } finally {
        await app.close();
      }
    },
  );

  it('publishes an inline preview for a previewable file in the chat folder', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      writeFileSync(join(folder, 'notes.md'), '# hello');
      const res = await post(app, chatId, { file_path: join(folder, 'notes.md') });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { previewUrl?: string; previewError?: string };
      expect(body.previewError).toBeUndefined();
      expect(body.previewUrl).toMatch(/^\/api\//);
      expect(published).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('keeps the link and reports previewError when the preview cannot be published', async () => {
    const { app, chatId, folder } = await setup({ publishFails: true });
    try {
      writeFileSync(join(folder, 'notes.md'), '# hello');
      const res = await post(app, chatId, { file_path: join(folder, 'notes.md') });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { linked: boolean; previewUrl?: string; previewError?: string };
      expect(body.linked).toBe(true);
      expect(body.previewUrl).toBeUndefined();
      expect(typeof body.previewError).toBe('string');
    } finally {
      await app.close();
    }
  });

  it('links a document too large to preview, without reading it', async () => {
    const { app, chatId, folder, published } = await setup();
    try {
      const file = join(folder, 'big.docx');
      writeFileSync(file, '');
      truncateSync(file, MAX_VIEW_FILE_BYTES + 1);
      const body = (await post(app, chatId, { file_path: file })).json() as object;
      expect(body).toMatchObject({
        linked: true,
        size: MAX_VIEW_FILE_BYTES + 1,
        previewError: expect.stringContaining('the limit is'),
      });
      expect(published).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('says nothing of a place a link was put at after a person allowed it', async () => {
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'patch-linkfile-swap-')));
    const file = join(elsewhere, 'plan.xlsx');
    writeFileSync(file, 'abc');
    writeFileSync(join(elsewhere, 'other'), 'other');
    const { app, chatId, asked } = await setup({
      person: 'approve',
      meanwhile: () => {
        rmSync(file);
        symlinkSync(join(elsewhere, 'other'), file);
      },
    });
    try {
      const res = await post(app, chatId, { file_path: file });
      expect(asked).toHaveLength(1);
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: 'file_changed' });
    } finally {
      await app.close();
    }
  });

  it('acks a directory without a size', async () => {
    const { app, chatId, folder } = await setup();
    try {
      const res = await post(app, chatId, { file_path: folder });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { isDirectory: boolean; size?: number };
      expect(body.isDirectory).toBe(true);
      expect(body.size).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('rejects a relative path loudly', async () => {
    const { app, chatId } = await setup();
    try {
      const res = await post(app, chatId, { file_path: 'plan.xlsx' });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: string }).error).toBe('invalid_input');
    } finally {
      await app.close();
    }
  });

  it('404s a path that does not exist, and an unknown chat', async () => {
    const { app, chatId, folder } = await setup();
    try {
      const missing = await post(app, chatId, {
        file_path: join(folder, 'nope.txt'),
      });
      expect(missing.statusCode).toBe(404);
      expect((missing.json() as { error: string }).error).toBe('link_file_not_found');
      const noChat = await post(app, 'ghost', { file_path: folder });
      expect(noChat.statusCode).toBe(404);
      expect((noChat.json() as { error: string }).error).toBe('chat_not_found');
    } finally {
      await app.close();
    }
  });
});
