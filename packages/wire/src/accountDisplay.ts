// How a stored account label reads on screen (spec/10 § Naming). The server
// stored "Claude API (paid)" and "OpenAI API (paid)" as the default label of an
// API-key account before the agreed names existed; those labels stay as they
// are in the store, and every surface shows the agreed names instead.

const DISPLAY: Readonly<Record<string, string>> = {
  'Claude API (paid)': 'Anthropic API key',
  'OpenAI API (paid)': 'OpenAI API key',
};

export function accountDisplayLabel(label: string): string {
  return DISPLAY[label] ?? label;
}

/** `secrets` with every account's label shown by its agreed name; ids and everything else untouched. */
export function withDisplayLabels<
  T extends { claude?: readonly { label: string }[]; codex?: readonly { label: string }[] },
>(secrets: T): T {
  const show = <A extends { label: string }>(list: readonly A[] | undefined): A[] | undefined =>
    list?.map((a) => (DISPLAY[a.label] === undefined ? a : { ...a, label: DISPLAY[a.label]! }));
  const claude = show(secrets.claude);
  const codex = show(secrets.codex);
  return {
    ...secrets,
    ...(claude !== undefined ? { claude } : {}),
    ...(codex !== undefined ? { codex } : {}),
  };
}

/**
 * How a chat's account picker reads closed: a locked chat names its account; an
 * unlocked one reads Auto, with the account its latest turn ran on, so a pick
 * the strategy made never looks like a lock.
 */
export function chatAccountLabel(locked: string | undefined, ranOn: string | undefined): string {
  if (locked !== undefined) return locked;
  return ranOn === undefined ? 'Auto' : `Auto (${ranOn})`;
}
