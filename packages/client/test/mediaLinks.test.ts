import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { clearMediaLinks, mediaLink, pageLink, peekMediaLink, useMediaLink } from '../src/index.js';
// The object the resolver calls; `api` is a copy of it, so a stub there is never reached.
import { mediaApi } from '../src/rest/endpoints/media.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 60 * 60 * 1000;
const FILE = '/api/chats/c/attachment/a';
const OTHER = '/api/new-chat-drafts/d/attachment/b';
const PAGE = '/api/chats/c/artifact/p';

let ask: MockInstance<typeof mediaApi.mediaLinks>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  clearMediaLinks();
  ask = vi.spyOn(mediaApi, 'mediaLinks').mockImplementation((paths) =>
    Promise.resolve({
      links: Object.fromEntries(paths.map((p) => [p, `${p}?link=L`])),
      expiresAt: Date.now() + 12 * HOUR,
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('mediaLink', () => {
  it('leaves what is not a server file as it is', async () => {
    for (const address of ['blob:x', 'data:x', 'https://example.com/a.png', '/api/download/x']) {
      expect(await mediaLink(address)).toBe(address);
      expect(await pageLink(address)).toBe(address);
      expect(peekMediaLink(address)).toBe(address);
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks once for everything wanted together, and keeps what it was given', async () => {
    const got = await Promise.all([mediaLink(FILE), mediaLink(OTHER), mediaLink(FILE)]);
    expect(got).toEqual([`${FILE}?link=L`, `${OTHER}?link=L`, `${FILE}?link=L`]);
    expect(ask.mock.calls).toEqual([[[FILE, OTHER]]]);
    expect(peekMediaLink(FILE)).toBe(`${FILE}?link=L`);
  });

  it('splits a very large ask', async () => {
    await Promise.all(Array.from({ length: 201 }, (_, i) => mediaLink(`${FILE}${i}`)));
    expect(ask.mock.calls.map((c) => c[0].length)).toEqual([200, 1]);
  });

  it('keeps a width and drops a signature the record carried', async () => {
    expect(await mediaLink(`${PAGE}?sig=old&w=200`)).toBe(`${PAGE}?link=L&w=200`);
  });

  it('asks again when a link is close to stopping', async () => {
    await mediaLink(FILE);
    vi.setSystemTime(Date.now() + 11.5 * HOUR);
    expect(peekMediaLink(FILE)).toBeNull();
    await mediaLink(FILE);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('fails when the server refuses or leaves a path out', async () => {
    ask.mockRejectedValueOnce(new Error('unauthenticated'));
    await expect(mediaLink(FILE)).rejects.toThrow('unauthenticated');
    ask.mockResolvedValueOnce({ links: {}, expiresAt: Date.now() });
    await expect(mediaLink(FILE)).rejects.toThrow('no link for');
    expect(await mediaLink(FILE)).toBe(`${FILE}?link=L`);
  });
});

describe('pageLink', () => {
  it('asks for a view link for an artifact, and a read link for any other file', async () => {
    const view = vi.spyOn(mediaApi, 'viewArtifact').mockResolvedValue({ url: `${PAGE}?link=w` });
    expect(await pageLink(`${PAGE}?sig=old`)).toBe(`${PAGE}?link=w`);
    expect(view.mock.calls).toEqual([['c', 'p']]);
    expect(await pageLink(FILE)).toBe(`${FILE}?link=L`);
  });
});

describe('useMediaLink', () => {
  async function render(address: string | null) {
    const seen: ReturnType<typeof useMediaLink>[] = [];
    function Probe({ at }: { at: string | null }) {
      seen.push(useMediaLink(at));
      return null;
    }
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(createElement(Probe, { at: address }));
    });
    return { tree, last: () => seen[seen.length - 1]! };
  }

  it('is null with no address and passes other addresses through', async () => {
    expect((await render(null)).last()).toEqual({ url: null, error: null });
    expect((await render('data:x')).last()).toEqual({ url: 'data:x', error: null });
  });

  it('gives the link when it arrives, renews it, and stops on unmount', async () => {
    const { tree, last } = await render(FILE);
    expect(last()).toEqual({ url: `${FILE}?link=L`, error: null });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12 * HOUR);
    });
    expect(ask).toHaveBeenCalledTimes(2);
    act(() => tree.unmount());
    await vi.advanceTimersByTimeAsync(24 * HOUR);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('says why there is no link', async () => {
    ask.mockRejectedValue(new Error('unauthenticated'));
    expect((await render(FILE)).last()).toEqual({ url: null, error: 'unauthenticated' });
  });

  it('ignores an answer that arrives after it is gone', async () => {
    let answer!: (v: { links: Record<string, string>; expiresAt: number }) => void;
    ask.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const { tree, last } = await render(FILE);
    act(() => tree.unmount());
    answer({ links: { [FILE]: `${FILE}?link=L` }, expiresAt: Date.now() + 12 * HOUR });
    await vi.advanceTimersByTimeAsync(0);
    expect(last()).toEqual({ url: null, error: null });
  });
});
