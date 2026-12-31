/** A `{ id, label }` delegate-create ack, however the tool layer wrapped it. */
export function delegateAckPayload(result: unknown): { id: string; label: string } | null {
  const asAck = (v: unknown): { id: string; label: string } | null => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const id = (v as Record<string, unknown>)['id'];
    const label = (v as Record<string, unknown>)['label'];
    return typeof id === 'string' && id !== '' && typeof label === 'string' && label !== ''
      ? { id, label }
      : null;
  };
  const direct = asAck(result);
  if (direct) return direct;
  if (typeof result !== 'object' || result === null) return null;
  const content = Array.isArray(result) ? result : (result as Record<string, unknown>)['content'];
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const text = (block as Record<string, unknown>)['text'];
    if (typeof text !== 'string') continue;
    try {
      const parsed = asAck(JSON.parse(text));
      if (parsed) return parsed;
    } catch {
      // Not this block.
    }
  }
  return null;
}
