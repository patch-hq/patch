/** The surface id the server named for this device; a server that did not name it has not recognised the credential yet. */
export function surfaceIdOf(me: { surface?: { surfaceId: string } }): string {
  if (!me.surface) throw new Error('the server has not named this device yet');
  return me.surface.surfaceId;
}
