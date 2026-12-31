import { splitLinks } from '@patch/wire';
import { canOpenLink } from './linkRouter';

// How the chat's markdown-it is set up. `typographer` is on for its smart
// quotes, but its text replacements are not: they rewrite what the agent
// actually wrote — "(c)" becomes ©, "(r)" ®, "--" an en dash, "+-" ± — so an
// answer that lists options as "(a) … (c)" came out with a copyright sign.

/** The slice of markdown-it this needs, so the library's own type is not imported here. */
interface Configurable {
  disable(rules: string | string[]): unknown;
  linkify: unknown;
}

/** An address found in a text, as markdown-it's own linkifier reports one. */
interface LinkMatch {
  index: number;
  lastIndex: number;
  text: string;
  url: string;
  schema: string;
}

function linkMatches(text: string): LinkMatch[] {
  const matches: LinkMatch[] = [];
  let index = 0;
  for (const { text: words, href } of splitLinks(text, canOpenLink)) {
    const lastIndex = index + words.length;
    if (href !== null) {
      matches.push({ index, lastIndex, text: words, url: href, schema: href.split('//')[0]! });
    }
    index = lastIndex;
  }
  return matches;
}

/** What makes an address a link is Patch's own rule, the same in a message, in code and in a tool's output. */
const linkify = {
  pretest: () => true,
  test: (text: string) => linkMatches(text).length > 0,
  match: linkMatches,
};

export function configureMarkdownIt<T extends Configurable>(md: T): T {
  md.disable('replacements');
  md.linkify = linkify;
  return md;
}

/** The slice of markdown-it that chooses which of its passes run. */
interface Passes {
  core: { ruler: { enableOnly(rules: string[]): unknown } };
}

/** Only find where blocks begin and end, leaving the words inside them unread. */
export function blocksOnly<T extends Passes>(md: T): T {
  md.core.ruler.enableOnly(['normalize', 'block']);
  return md;
}
