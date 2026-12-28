// Which messages a page may put to its agent (spec/14 § Artifacts — Page actions). The page's own
// script runs beside whatever else is on the page, so its word is worth nothing here: the actions
// that wake the agent are read from the page as it was published.

/** Characters that break a line or hide text: one action is one line, as the user was shown it. */
// eslint-disable-next-line no-control-regex
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const ACTIONS_ID = /(?:^|\s)id\s*=\s*(?:"patch-actions"|'patch-actions'|patch-actions(?=\s|$))/i;

/** The actions the published page declares with `wake: true`. */
function wakingActions(html: string): string[] {
  for (const [, attributes, body] of html.matchAll(SCRIPT)) {
    if (!ACTIONS_ID.test(attributes!)) continue;
    let declared: unknown;
    try {
      declared = JSON.parse(body!);
    } catch {
      return [];
    }
    if (typeof declared !== 'object' || declared === null) return [];
    return Object.entries(declared)
      .filter(([, a]) => (a as { wake?: unknown } | null)?.wake === true)
      .map(([name]) => name);
  }
  return [];
}

/** Whether `text` is a waking action the page declares, alone or followed by its detail as JSON. */
export function isDeclaredAction(html: string, text: string): boolean {
  if (UNSEEN.test(text)) return false;
  return wakingActions(html).some((name) => {
    if (text === name) return true;
    if (!text.startsWith(`${name} `)) return false;
    try {
      JSON.parse(text.slice(name.length + 1));
      return true;
    } catch {
      return false;
    }
  });
}
