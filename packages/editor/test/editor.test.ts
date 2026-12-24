import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditor, languageOf, UNDO_LABEL, type Editor } from '../src/index.js';

let open: Editor | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
  document.body.innerHTML = '';
});

function mount(options: Partial<Parameters<typeof createEditor>[1]> = {}): Editor {
  const parent = document.body.appendChild(document.createElement('div'));
  open = createEditor(parent, { path: '/a/notes.txt', doc: 'one\ntwo\nthree', ...options });
  return open;
}

describe('languageOf', () => {
  it('wraps Markdown and unknown files, not code', () => {
    expect(languageOf('/x/README.md')).toMatchObject({ label: 'Markdown', wrap: true });
    expect(languageOf('/x/file.zzz')).toMatchObject({ label: 'Plain text', wrap: true });
    expect(languageOf('/x/app.ts')).toMatchObject({ label: 'TypeScript', wrap: false });
  });

  it('loads a language, or none for plain text', async () => {
    expect(await languageOf('/x/a.json').load()).not.toBeNull();
    expect(await languageOf('/x/a.zzz').load()).toBeNull();
    expect(await languageOf('/x/a.md').load()).not.toBeNull();
  });
});

describe('createEditor', () => {
  it('holds the text and replaces it without reporting a user change', () => {
    const onChange = vi.fn();
    const editor = mount({ onChange });
    expect(editor.getText()).toBe('one\ntwo\nthree');
    editor.setDoc('one\n2\nthree');
    expect(editor.getText()).toBe('one\n2\nthree');
    expect(onChange).not.toHaveBeenCalled();
    editor.setDoc('one\n2\nthree');
  });

  it('leaves autocorrect off unless the page asks for it', () => {
    const attribute = () => document.querySelector('.cm-content')!.getAttribute('autocorrect');
    mount();
    expect(attribute()).toBe('off');
    open!.destroy();
    mount({ autocorrect: true });
    expect(attribute()).toBe('on');
  });

  it('keeps the cursor through a reload that changes text after it', () => {
    const positions: number[] = [];
    const editor = mount({ line: 2, onCursor: (p) => positions.push(p.line) });
    editor.setDoc('one\ntwo\nthree\nfour');
    editor.goToLine(99);
    expect(positions.at(-1)).toBe(4);
    expect(positions).toContain(2);
  });

  it('shows changes against a baseline, one Undo control each, and reverts on use', () => {
    const counts: number[] = [];
    const onChange = vi.fn();
    const editor = mount({
      doc: 'one\nTWO\nthree',
      baseline: 'one\ntwo\nthree',
      onChunks: (n) => counts.push(n),
      onChange,
    });
    expect(counts.at(-1)).toBe(1);
    const buttons = document.querySelectorAll<HTMLButtonElement>('.cm-undo-change');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]!.textContent).toBe(UNDO_LABEL);
    buttons[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(editor.getText()).toBe('one\ntwo\nthree');
    expect(counts.at(-1)).toBe(0);
    expect(onChange).toHaveBeenCalled();
  });

  it('changes and removes the baseline in place', () => {
    const counts: number[] = [];
    const editor = mount({ onChunks: (n) => counts.push(n) });
    editor.setBaseline('one\nthree');
    expect(counts.at(-1)).toBe(1);
    editor.setBaseline(null);
    expect(counts.at(-1)).toBe(0);
  });

  it('has no Undo control when read-only', () => {
    mount({ doc: 'a', baseline: 'b', readOnly: true });
    expect(document.querySelectorAll('.cm-undo-change')).toHaveLength(0);
    expect(document.querySelectorAll('.cm-chunkButtons span').length).toBeGreaterThan(0);
  });

  it('opens find', () => {
    mount().openFind();
    expect(document.querySelector('.cm-search')).not.toBeNull();
  });
});
