import { describe, expect, it } from 'vitest';
import {
  chatPreviews,
  linkFilePayload,
  sentAttachments,
  viewFilePayload,
  type ChatEventEntry,
} from '../../src/index.js';

const served = (id: string): string => `/api/chats/c1/artifact/${id}`;
const block = (ack: unknown): object[] => [{ type: 'text', text: JSON.stringify(ack) }];

function shown(callId: string, ack: unknown, tool = 'mcp__patch__view_file'): ChatEventEntry[] {
  return [
    { kind: 'tool_call', tool, callId },
    { kind: 'tool_result', callId, toolResult: block(ack) },
  ];
}

describe('file card acks', () => {
  const ack = { kind: 'image', url: served('a'), name: 'a.png', width: 10, height: 20 };

  it('reads the ack bare, as content blocks, and in the replayed envelope', () => {
    for (const result of [ack, block(ack), { content: block(ack) }]) {
      expect(viewFilePayload(result)).toMatchObject(ack);
    }
  });

  it('reads past blocks that are not the ack', () => {
    expect(viewFilePayload([null, { text: 'not json' }, ...block(ack)])).toMatchObject(ack);
  });

  it('refuses an address off the server, and a kind it does not know', () => {
    expect(viewFilePayload({ ...ack, url: 'https://x.test/a.png' })).toBeNull();
    expect(viewFilePayload({ ...ack, kind: 'link' })).toBeNull();
    expect(viewFilePayload(null)).toBeNull();
  });

  it('reads a link_file ack', () => {
    const link = { kind: 'link', name: 'a.docx', absPath: '/tmp/a.docx', isDirectory: false };
    expect(linkFilePayload(block(link))).toMatchObject({ name: 'a.docx', absPath: '/tmp/a.docx' });
    expect(linkFilePayload(ack)).toBeNull();
  });
});

describe('sentAttachments', () => {
  it('shows a sent picture from this device, and a PDF once the server has it', () => {
    const localAttachments = [
      { name: 'a.png', kind: 'image' as const, uri: 'blob:a' },
      { name: 'b.pdf', kind: 'file' as const, mimeType: 'application/pdf' },
    ];
    const attachments = [
      { id: '1', name: 'a.png', mimeType: 'image/png', kind: 'image' as const },
      { id: '2', name: 'b.pdf', mimeType: 'application/pdf', kind: 'file' as const },
    ];
    const urls = (entry: Parameters<typeof sentAttachments>[1]) =>
      sentAttachments('c1', entry).map((f) => f.preview?.url);
    expect(urls({ localAttachments })).toEqual(['blob:a', undefined]);
    expect(urls({ localAttachments, attachments })).toEqual([
      'blob:a',
      '/api/chats/c1/attachment/2',
    ]);
  });
});

describe('chatPreviews', () => {
  it('lists pictures and files in transcript order, each address once', () => {
    const image = { kind: 'image', url: served('pic'), name: 'pic.png' };
    const timeline: ChatEventEntry[] = [
      {
        kind: 'message',
        role: 'user',
        attachments: [{ id: 'up', name: 'up.png', mimeType: 'image/png', kind: 'image' }],
      },
      ...shown('1', image),
      ...shown('2', {
        kind: 'file',
        url: served('doc'),
        previewUrl: served('doc-page'),
        name: 'q.docx',
      }),
      ...shown('3', { kind: 'html', url: served('page'), name: 'p.html' }),
      ...shown('4', image),
      ...shown(
        '5',
        { kind: 'link', name: 'l.csv', absPath: '/l.csv', previewUrl: served('link') },
        'mcp__patch__link_file',
      ),
    ];
    expect(chatPreviews('c1', timeline).map((p) => [p.kind, p.url, p.file])).toEqual([
      ['image', '/api/chats/c1/attachment/up', '/api/chats/c1/attachment/up'],
      ['image', served('pic'), served('pic')],
      ['document', served('doc-page'), served('doc')],
      ['page', served('page'), null],
      ['document', served('link'), null],
    ]);
  });

  it("leaves out what has no preview, and other tools' results", () => {
    const timeline: ChatEventEntry[] = [
      ...shown('1', { kind: 'file', url: served('zip'), name: 'a.zip' }),
      ...shown('2', { kind: 'video', url: served('v'), name: 'v.mp4' }),
      ...shown('3', { kind: 'image', url: served('x'), name: 'x.png' }, 'Read'),
      { kind: 'tool_call', tool: 'view_file', callId: 'pending' },
    ];
    expect(chatPreviews('c1', timeline)).toEqual([]);
  });
});
