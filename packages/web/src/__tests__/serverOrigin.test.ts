// The server's address, for codes and commands that must name it (spec/05 § Desktop web bundle).
import { afterEach, describe, expect, it } from 'vitest';
import { serverOrigin, serverUrl } from '../lib/serverOrigin.js';

afterEach(() => {
  delete (window as unknown as { patch?: unknown }).patch;
});

describe('serverOrigin', () => {
  it("is the page's own origin in a browser", () => {
    expect(serverOrigin()).toBe(window.location.origin);
  });

  it("is the server the shell names when the page is served from the app's own screens", () => {
    (window as unknown as { patch: unknown }).patch = { serverOrigin: 'https://patch.example.com' };
    expect(serverOrigin()).toBe('https://patch.example.com');
  });

  it("shows a server on this computer by its lasting address, and calls it by the app's door", () => {
    (window as unknown as { patch: unknown }).patch = {
      serverOrigin: 'http://127.0.0.1:52001',
      serverAddress: 'http://127.0.0.1:21001',
    };
    expect(serverOrigin()).toBe('http://127.0.0.1:21001');
    expect(serverUrl('/api/chats')).toBe('http://127.0.0.1:52001/api/chats');
  });

  it("is the page's own origin on a shell that still loads the page from the server", () => {
    (window as unknown as { patch: unknown }).patch = {};
    expect(serverOrigin()).toBe(window.location.origin);
  });
});

describe('where the desktop page reaches the server', () => {
  afterEach(() => {
    delete (window as { patch?: unknown }).patch;
  });

  it('puts every server path, and the sockets, on the server, not on patch://app', async () => {
    (window as { patch?: unknown }).patch = { serverOrigin: 'https://patch.example.com' };
    const { serverUrl, serverWsUrl } = await import('../lib/serverOrigin.js');
    expect(serverUrl('/api/chats')).toBe('https://patch.example.com/api/chats');
    expect(serverWsUrl('/ws')).toBe('wss://patch.example.com/ws');
    expect(serverWsUrl('/audio/s1')).toBe('wss://patch.example.com/audio/s1');
  });

  it('keeps a local server on ws, and leaves addresses that are not paths alone', async () => {
    (window as { patch?: unknown }).patch = { serverOrigin: 'http://127.0.0.1:4100' };
    const { serverUrl, serverWsUrl } = await import('../lib/serverOrigin.js');
    expect(serverWsUrl('/ws')).toBe('ws://127.0.0.1:4100/ws');
    for (const already of ['blob:x', 'data:image/png;base64,AA', 'https://other.example/a.png']) {
      expect(serverUrl(already)).toBe(already);
    }
  });

  it('in a browser, paths stay relative to the page', async () => {
    const { serverUrl } = await import('../lib/serverOrigin.js');
    expect(serverUrl('/api/chats')).toBe('/api/chats');
  });
});
