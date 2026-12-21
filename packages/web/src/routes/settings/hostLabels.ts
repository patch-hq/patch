// How a host's machine reads in Settings → Hosts.

/** A machine serial (`WC-M-K0X7P0RV6C`) rather than a name someone chose. */
export function looksLikeSerial(name: string): boolean {
  return /^(?=.*\d)(?=.*[A-Z])[A-Z0-9][A-Z0-9-]{7,}$/.test(name);
}
