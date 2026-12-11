// PageFind — the find bar over a chat transcript or Settings (spec/14 § Find in page).

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { PageFind } from '../components/PageFind.js';

// jsdom has neither the CSS Custom Highlight API nor range geometry.
beforeEach(() => {
  (globalThis as { CSS?: unknown }).CSS = {
    highlights: { set: () => undefined, delete: () => undefined },
  };
  (globalThis as { Highlight?: unknown }).Highlight = class {};
  (Range.prototype as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
    top: 0,
    height: 0,
  });
});
afterEach(cleanup);

function setup(paragraphs: string[]) {
  const stream = document.createElement('div');
  stream.innerHTML = paragraphs.map((p) => `<p>${p}</p>`).join('');
  document.body.appendChild(stream);
  const ref = createRef<HTMLElement>();
  (ref as { current: HTMLElement | null }).current = stream;
  render(<PageFind streamRef={ref} label="chat" />);
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true }));
  });
  return { stream };
}

describe('PageFind', () => {
  it('leaves ⌘F to the code editor when focus is inside it', () => {
    const host = document.createElement('div');
    host.className = 'monaco-editor';
    const ta = document.createElement('textarea');
    host.appendChild(ta);
    document.body.appendChild(host);
    const stream = document.createElement('div');
    document.body.appendChild(stream);
    const ref = createRef<HTMLElement>();
    (ref as { current: HTMLElement | null }).current = stream;
    render(<PageFind streamRef={ref} label="chat" />);
    const ev = new KeyboardEvent('keydown', {
      key: 'f',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      ta.dispatchEvent(ev);
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.queryByTestId('chat-find-input')).toBeNull();
    host.remove();
    stream.remove();
  });

  it('stays on the current match when the page grows under an unchanged query', async () => {
    const { stream } = setup(['a cat', 'another cat', 'the third cat']);
    const input = screen.getByTestId('chat-find-input');
    fireEvent.change(input, { target: { value: 'cat' } });
    expect(screen.getByTestId('chat-find-count').textContent).toBe('1/3');
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('chat-find-count').textContent).toBe('3/3');

    // A reply streams in: the transcript changes, the query does not.
    stream.insertAdjacentHTML('beforeend', '<p>one more cat</p>');
    await waitFor(() => expect(screen.getByTestId('chat-find-count').textContent).toBe('3/4'));
    stream.remove();
  });

  it('goes back to the first match when the query changes', () => {
    const { stream } = setup(['a cat', 'another cat', 'a cow']);
    const input = screen.getByTestId('chat-find-input');
    fireEvent.change(input, { target: { value: 'cat' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('chat-find-count').textContent).toBe('2/2');
    fireEvent.change(input, { target: { value: 'c' } });
    expect(screen.getByTestId('chat-find-count').textContent).toBe('1/3');
    stream.remove();
  });
});
