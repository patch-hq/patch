// How the chat's markdown-it is set up. `typographer` is on for its smart
// quotes, but its text replacements are not: they rewrite what the agent
// actually wrote — "(c)" becomes ©, "(r)" ®, "--" an en dash, "+-" ± — so an
// answer that lists options as "(a) … (c)" came out with a copyright sign.

/** The slice of markdown-it this needs, so the library's own type is not imported here. */
interface Configurable {
  disable(rules: string | string[]): unknown;
}

export function configureMarkdownIt<T extends Configurable>(md: T): T {
  md.disable('replacements');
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
