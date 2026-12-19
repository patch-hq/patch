/** Does a client-supplied relative path climb out with a `..` segment? `notes..md` is just a name. */
export function hasParentSegment(path: string): boolean {
  return path.split(/[\\/]/).includes('..');
}

/** Why a path is refused at the boundary, or null. The host validates again against its real root. */
export function pathRefusal(
  path: unknown,
  opts: { allowEmpty?: boolean } = {},
): { error: 'path_invalid'; message: string } | null {
  const ok =
    typeof path === 'string' &&
    (path !== '' || opts.allowEmpty === true) &&
    !hasParentSegment(path) &&
    !path.startsWith('/');
  return ok ? null : { error: 'path_invalid', message: 'path must be relative' };
}
