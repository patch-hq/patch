/** A host as it is named to a person: its id and the name it goes by, if any. */
export interface NamedHost {
  hostId: string;
  hostName: string | null;
}

/**
 * Resolve what a person or agent typed to a registered host: its NAME, or a
 * `hostId` prefix. An ambiguous or unknown value throws, listing the
 * candidates, rather than silently picking — acting on the wrong host is the
 * failure this prevents.
 */
export function pickHost(hosts: readonly NamedHost[], needle: string): string {
  // An empty needle is a prefix of every id; it names no host at all.
  if (needle === '') throw new Error('the host must not be empty');
  // Names are matched exactly first, then ignoring case/surrounding space, so
  // `laptop` finds "Laptop" the way a person typing it expects.
  const exact = hosts.filter((h) => h.hostName === needle);
  const folded = needle.trim().toLowerCase();
  const byName =
    exact.length > 0 ? exact : hosts.filter((h) => h.hostName?.trim().toLowerCase() === folded);
  if (byName.length === 1) return byName[0]!.hostId;
  // Several hosts sharing the name is ambiguous; never fall through to ids.
  const byPrefix =
    byName.length > 1 ? [] : hosts.filter((h) => h.hostId.toLowerCase().startsWith(folded));
  if (byPrefix.length === 1) return byPrefix[0]!.hostId;
  const candidates = (byName.length > 1 ? byName : byPrefix)
    .map((h) => `${h.hostId}${h.hostName ? ` (${h.hostName})` : ''}`)
    .join(', ');
  throw new Error(
    candidates.length > 0
      ? `host "${needle}" is ambiguous — candidates: ${candidates}`
      : `host "${needle}" matches no registered host (known: ${hosts
          .map((h) => h.hostName ?? h.hostId)
          .join(', ')})`,
  );
}
