// Highlighted code cut at its addresses, so each can be drawn as a link.
import { splitLinks } from '@patch/wire';
import { canOpenLink } from '../ContentLink.js';

export interface HtmlPiece {
  html: string;
  href: string | null;
}

const TOKEN = /<\/span>|<span[^>]*>|&[^;]+;|[^<&]+/g;

/**
 * `html` is highlight.js's output for `source`: the same characters, some escaped, inside nested spans. A colour can
 * begin or end in the middle of an address, so each piece closes the spans open at its end and the next reopens them.
 */
export function linkHtml(html: string, source: string): HtmlPiece[] {
  const segments = splitLinks(source, canOpenLink);
  if (segments.every((seg) => seg.href === null)) return [{ html, href: null }];
  const pieces: HtmlPiece[] = [];
  const open: string[] = [];
  let piece = '';
  let left = segments[0]!.text.length;
  const take = (markup: string, characters: number): void => {
    piece += markup;
    left -= characters;
    if (left > 0) return;
    pieces.push({
      html: piece + '</span>'.repeat(open.length),
      href: segments[pieces.length]!.href,
    });
    piece = open.join('');
    left = segments[pieces.length]?.text.length ?? Infinity;
  };
  for (const [token] of html.matchAll(TOKEN)) {
    if (token.startsWith('<')) {
      if (token === '</span>') open.pop();
      else open.push(token);
      piece += token;
    } else if (token.startsWith('&')) {
      take(token, 1);
    } else {
      for (let at = 0; at < token.length; ) {
        const characters = Math.min(left, token.length - at);
        take(token.slice(at, at + characters), characters);
        at += characters;
      }
    }
  }
  return pieces;
}
