import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, it, expect, vi } from 'vitest';
import { ApiError, answerPadEditor, usePadFrameUrl } from '../src/index.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ask = { type: 'pad:send', id: 'care', batch: 'abcdef012345' };

describe('answerPadEditor', () => {
  it('tells an editor reporting its state that this surface sends', async () => {
    const send = vi.fn();
    expect(await answerPadEditor('care', { type: 'pad:state', id: 'care' }, send)).toEqual({
      type: 'pad:host',
      send: true,
      message: true,
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends the batch the editor names and says it was sent', async () => {
    const send = vi.fn().mockResolvedValue({});
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: true,
    });
    expect(send.mock.calls).toEqual([['care', 'abcdef012345', undefined]]);
  });

  it('passes on what was typed with the batch', async () => {
    const send = vi.fn().mockResolvedValue({});
    await answerPadEditor('care', { ...ask, message: 'Bigger, please' }, send);
    expect(send.mock.calls).toEqual([['care', 'abcdef012345', 'Bigger, please']]);
  });

  it('passes on the status of a send the server refused', async () => {
    const send = vi.fn().mockRejectedValue(new ApiError(409, 'nothing to send', null));
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: false,
      status: 409,
      error: 'nothing to send',
    });
  });

  it('gives no status when the server never answered, so the editor asks again', async () => {
    const send = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await answerPadEditor('care', ask, send)).toEqual({
      type: 'pad:sent',
      batch: 'abcdef012345',
      ok: false,
      error: 'Failed to fetch',
    });
  });

  it('answers nothing to a send for another Pad, a send naming no batch, or any other message', () => {
    const send = vi.fn();
    for (const message of [
      { ...ask, id: 'other' },
      { type: 'pad:send', id: 'care' },
      { type: 'pad:send', id: 'care', batch: 7 },
      { ...ask, message: 7 },
      { type: 'pad:dictate', action: 'start' },
      'pad:send',
      null,
      undefined,
    ]) {
      expect(answerPadEditor('care', message, send)).toBeNull();
    }
    expect(send).not.toHaveBeenCalled();
  });
});

describe('usePadFrameUrl', () => {
  function mount(padId: string, current: string | undefined) {
    let value!: ReturnType<typeof usePadFrameUrl>;
    const Probe = (props: { padId: string; current: string | undefined }): null => {
      value = usePadFrameUrl(props.padId, props.current);
      return null;
    };
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(Probe, { padId, current }));
    });
    return {
      url: () => value.frameUrl,
      relink: () => act(() => value.relink()),
      show: (nextId: string, next: string | undefined) =>
        act(() => root.update(createElement(Probe, { padId: nextId, current: next }))),
      unmount: () => act(() => root.unmount()),
    };
  }

  it('keeps the address the Pad was opened with while the server hands out others', () => {
    const view = mount('care', undefined);
    expect(view.url()).toBeUndefined();
    view.show('care', '/a/');
    expect(view.url()).toBe('/a/');
    view.show('care', '/b/');
    expect(view.url()).toBe('/a/');
    view.unmount();
  });

  it('takes the current address once the editor says its own stopped working', () => {
    const view = mount('care', '/a/');
    view.show('care', '/b/');
    view.relink();
    expect(view.url()).toBe('/b/');
    view.show('care', '/c/');
    expect(view.url()).toBe('/b/');
    view.unmount();
  });

  it('waits for a new address when the refused one is still the current one', () => {
    const view = mount('care', '/a/');
    view.relink();
    expect(view.url()).toBe('/a/');
    view.show('care', '/b/');
    expect(view.url()).toBe('/b/');
    view.unmount();
  });

  it('never gives one Pad the address of another', () => {
    const view = mount('care', '/a/');
    view.show('other', undefined);
    expect(view.url()).toBeUndefined();
    view.show('other', '/z/');
    expect(view.url()).toBe('/z/');
    view.unmount();
  });
});
