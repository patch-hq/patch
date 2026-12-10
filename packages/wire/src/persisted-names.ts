/**
 * Files and stored values written before the host rename carry `daemonId` keys.
 * This reads them under the current names. It is for data at rest only; frames
 * and requests arriving over the wire are never rewritten.
 */
export function canonicalizeHostNames(value: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
      if (k === 'daemonId' && !('hostId' in (v as object))) out.hostId = walk(child);
      else if (k === 'daemonVersion' && !('hostVersion' in (v as object)))
        out.hostVersion = walk(child);
      // Persisted registries still carry `homeHostId` / `homeDaemonId`; the `.strict()`
      // RegistryFile would reject either and the server would crash-loop on boot.
      else if ((k === 'homeDaemonId' || k === 'homeHostId') && !('managerHostId' in (v as object)))
        out.managerHostId = walk(child);
      else if (k === 'isHomeHost' && !('runsManager' in (v as object)))
        out.runsManager = walk(child);
      else out[k] = walk(child);
    }
    return out;
  };
  return walk(value);
}
