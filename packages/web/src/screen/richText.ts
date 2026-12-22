// A message's markdown as the screen draws it: paragraphs, headings, lists and
// bold, large enough to read across a room. Everything is set as text, never as
// HTML, so a message cannot put markup on the screen.

import { stripMarkdown } from '@patch/wire';

export type Block =
  | { kind: 'p' | 'h'; text: string }
  | { kind: 'li'; mark: string; text: string }
  | { kind: 'pre'; text: string };

/** Split a message into the blocks the screen draws. */
export function blocksOf(markdown: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let code: string[] | null = null;
  const flush = (): void => {
    if (para.length > 0) blocks.push({ kind: 'p', text: para.join(' ') });
    para = [];
  };
  for (const line of markdown.split('\n')) {
    if (/^\s*```/.test(line)) {
      if (code === null) {
        flush();
        code = [];
      } else {
        blocks.push({ kind: 'pre', text: code.join('\n') });
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    const heading = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line);
    const item = /^\s*(?:([-*+])|(\d+)[.)])\s+(.+)$/.exec(line);
    if (line.trim() === '' || /^\s*(?:[-*_]\s*){3,}$/.test(line)) flush();
    else if (/^\s*\|?[\s:|-]*-{3,}[\s:|-]*$/.test(line)) continue;
    else if (heading) {
      flush();
      blocks.push({ kind: 'h', text: heading[1]! });
    } else if (item) {
      flush();
      blocks.push({ kind: 'li', mark: item[2] ? `${item[2]}.` : '•', text: item[3]! });
    } else if (/^\s*\|/.test(line)) {
      flush();
      blocks.push({
        kind: 'p',
        text: line.replace(/^\s*\||\|\s*$/g, '').replace(/\s*\|\s*/g, ' · '),
      });
    } else para.push(line.trim());
  }
  if (code !== null) blocks.push({ kind: 'pre', text: code.join('\n') });
  flush();
  return blocks;
}

function inline(into: HTMLElement, text: string): void {
  text.split(/\*\*(.+?)\*\*/g).forEach((part, i) => {
    if (part === '') return;
    // stripMarkdown trims, so the spaces either side of a bold run are put back.
    const plain =
      (/^\s/.test(part) ? ' ' : '') + stripMarkdown(part) + (/\s$/.test(part) ? ' ' : '');
    if (i % 2 === 0) into.append(plain);
    else {
      const b = document.createElement('b');
      b.textContent = plain;
      into.append(b);
    }
  });
}

/** Draw a message into `into`, replacing what it held. */
export function drawMessage(into: HTMLElement, markdown: string): void {
  into.replaceChildren(
    ...blocksOf(markdown).map((b) => {
      const e = document.createElement(b.kind === 'pre' ? 'pre' : 'div');
      e.className = `b-${b.kind}`;
      if (b.kind === 'pre') e.textContent = b.text;
      else if (b.kind === 'li') {
        const mark = document.createElement('span');
        mark.textContent = b.mark;
        const body = document.createElement('div');
        inline(body, b.text);
        e.append(mark, body);
      } else inline(e, b.text);
      return e;
    }),
  );
}
