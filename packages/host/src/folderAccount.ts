import { isAbsolute, relative, sep } from 'node:path';
import type { SharedSettings } from '@patch/wire';

/**
 * The account a folder's chats start on (spec/10 § Folder accounts): the rule
 * for this host whose folder is, or contains, `folder`, the deepest winning.
 * A rule's account only applies to a chat whose provider holds it, so a Codex
 * chat in a folder ruled to a Claude account is left as it is.
 */
export function folderAccountFor(
  rules: SharedSettings['folderAccounts'],
  hostId: string,
  folder: string,
  held: readonly string[],
): string | undefined {
  const within = (root: string): boolean => {
    const rel = relative(root, folder);
    return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
  };
  const matching = rules
    .filter((r) => r.hostId === hostId && within(r.folder))
    .sort((a, b) => b.folder.length - a.folder.length);
  const rule = matching.find((r) => held.includes(r.accountId));
  return rule?.accountId;
}
