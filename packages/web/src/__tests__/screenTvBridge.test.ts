// screen/tvBridge.ts — the display page's bridge to the Patch TV app: the
// channel an updated TV gives the top document, and the interface of a TV app
// from before it. The token goes to the caller and nowhere else.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { tvBridge } from '../screen/tvBridge.js';

const TOKEN = 'device-token';

/** The TV app's side of the channel: it answers a token request and keeps everything posted. */
function channelOf(): {
  posted: unknown[];
  postMessage(m: string): void;
  onmessage: ((e: { data: string }) => void) | null;
} {
  const channel = {
    posted: [] as unknown[],
    onmessage: null as ((e: { data: string }) => void) | null,
    postMessage(m: string): void {
      const message = JSON.parse(m) as { kind: string };
      channel.posted.push(message);
      if (message.kind === 'token') channel.onmessage?.({ data: TOKEN });
    },
  };
  return channel;
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('the TV app’s bridge', () => {
  it('is absent outside the TV app', () => {
    expect(tvBridge({})).toBeUndefined();
  });

  it('asks the channel for the token and sends frames over it', async () => {
    const channel = channelOf();
    const bridge = tvBridge({ PatchTvChannel: channel })!;
    expect(await bridge.credential()).toEqual({ token: TOKEN });
    bridge.send(JSON.stringify({ type: 'screen_dismissed', pageId: 'p1' }));
    expect(channel.posted).toEqual([
      { kind: 'token' },
      { kind: 'frame', frame: { type: 'screen_dismissed', pageId: 'p1' } },
    ]);
  });

  it('shows the server the proof an app with a key makes, each answer to the one who asked', async () => {
    let n = 0;
    const signer = {
      onmessage: null as ((e: { data: string }) => void) | null,
      postMessage: () => {
        const answer = JSON.stringify({ token: TOKEN, proof: `proof${++n}` });
        setTimeout(() => signer.onmessage?.({ data: answer }));
      },
    };
    const bridge = tvBridge({ PatchTvChannel: channelOf(), PatchTvCredential: signer })!;
    expect(await Promise.all([bridge.credential(), bridge.credential()])).toEqual([
      { token: TOKEN, proof: 'proof1' },
      { token: TOKEN, proof: 'proof2' },
    ]);
  });

  it('prefers the channel when both exist', async () => {
    const legacy = { send: vi.fn(), token: vi.fn(() => 'old') };
    const bridge = tvBridge({ PatchTvChannel: channelOf(), PatchTv: legacy })!;
    expect(await bridge.credential()).toEqual({ token: TOKEN });
    expect(legacy.token).not.toHaveBeenCalled();
  });

  it('uses the interface of a TV app from before the channel', async () => {
    const sent: string[] = [];
    const bridge = tvBridge({ PatchTv: { send: (j) => sent.push(j), token: () => TOKEN } })!;
    expect(await bridge.credential()).toEqual({ token: TOKEN });
    bridge.send('{"type":"screen_dismissed","pageId":"p1"}');
    expect(sent).toEqual(['{"type":"screen_dismissed","pageId":"p1"}']);
  });

  it.each([
    ['the channel', () => ({ PatchTvChannel: channelOf() })],
    ['the old interface', () => ({ PatchTv: { send: () => {}, token: () => TOKEN } })],
  ])('over %s, posts the token to no frame and stores it nowhere', async (_name, host) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    document.body.append(frame);
    const toChild = vi.spyOn(frame.contentWindow!, 'postMessage');
    const toSelf = vi.spyOn(window, 'postMessage');
    const stored = vi.spyOn(Storage.prototype, 'setItem');

    expect(await tvBridge(host())!.credential()).toEqual({ token: TOKEN });

    expect(toChild).not.toHaveBeenCalled();
    expect(toSelf).not.toHaveBeenCalled();
    expect(stored).not.toHaveBeenCalled();
    expect(frame.contentWindow).not.toHaveProperty('PatchTvChannel');
    expect(frame.contentWindow).not.toHaveProperty('PatchTv');
  });
});
