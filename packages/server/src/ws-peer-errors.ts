// A client that breaks the WebSocket protocol (an unmasked frame, a bad opcode,
// a scanner speaking something else on /ws) makes `ws` raise an error on that
// one socket and close it with 1002. @fastify/websocket handles it but logs it
// at error level, and error-level lines are filed as server bugs. It is the
// peer's fault, not the server's: the logger demotes it to warn.
//
// Only `ws` protocol errors (code WS_ERR_*) are matched.

export function isPeerWsProtocolError(arg: unknown): boolean {
  if (!(arg instanceof Error)) return false;
  const code = (arg as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('WS_ERR_');
}
