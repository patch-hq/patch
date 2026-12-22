// What the relay and a server say to each other in control messages, where the
// Node relay and the Worker must agree.

/** The server's reason for closing a device, cut to what a close frame carries (123 bytes). */
export function closeReason(reason: unknown): string {
  if (typeof reason !== 'string' || reason === '') return 'closed by the server';
  const bytes = new TextEncoder().encode(reason);
  return bytes.length <= 120 ? reason : new TextDecoder().decode(bytes.subarray(0, 120));
}
