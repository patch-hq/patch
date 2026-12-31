// remark plugin: every address in a message is a link, written bare or inside inline code.
import { splitLinks, type TextSegment } from '@patch/wire';
import { canOpenLink } from '../ContentLink.js';

interface HastNode {
  type: 'text' | 'element';
  value?: string;
  tagName?: string;
  properties?: Record<string, string>;
  children?: HastNode[];
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  data?: { hChildren?: HastNode[] };
  children?: MdNode[];
}

const linkNode = (href: string, child: MdNode): MdNode => ({
  type: 'link',
  url: href,
  children: [child],
});

function codeChild({ text, href }: TextSegment): HastNode {
  const words: HastNode = { type: 'text', value: text };
  return href === null
    ? words
    : { type: 'element', tagName: 'a', properties: { href }, children: [words] };
}

function linked(node: MdNode): MdNode[] {
  if (node.type !== 'text' && node.type !== 'inlineCode') {
    visit(node);
    return [node];
  }
  const segments = splitLinks(node.value ?? '', canOpenLink);
  if (segments.every((seg) => seg.href === null)) return [node];
  if (node.type === 'text') {
    return segments.map(({ text, href }) => {
      const words = { type: 'text', value: text };
      return href === null ? words : linkNode(href, words);
    });
  }
  const [only] = segments;
  if (segments.length === 1 && only?.href) return [linkNode(only.href, node)];
  return [{ ...node, data: { ...node.data, hChildren: segments.map(codeChild) } }];
}

function visit(node: MdNode): void {
  if (!node.children || node.type === 'link' || node.type === 'linkReference') return;
  node.children = node.children.flatMap(linked);
}

export const remarkLinks = () => visit;
