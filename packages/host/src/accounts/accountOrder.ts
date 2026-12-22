/**
 * Why a requested account order cannot be applied, or undefined when it can:
 * it must name exactly the accounts held, each once, and is refused whole
 * rather than half-applied.
 */
export function accountOrderMismatch(
  held: readonly string[],
  requested: readonly string[],
): string | undefined {
  const problems: string[] = [];
  const unknown = requested.filter((id) => !held.includes(id));
  const missing = held.filter((id) => !requested.includes(id));
  const repeated = [...new Set(requested.filter((id, i) => requested.indexOf(id) !== i))];
  if (unknown.length) problems.push(`not held on this host: ${unknown.join(', ')}`);
  if (missing.length) problems.push(`left out: ${missing.join(', ')}`);
  if (repeated.length) problems.push(`named more than once: ${repeated.join(', ')}`);
  if (problems.length === 0) return undefined;
  return `the order must name each held account exactly once (holds: ${held.join(', ') || 'none'}) — ${problems.join('; ')}`;
}
