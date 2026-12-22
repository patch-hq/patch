// The one rule for an address this host dials to reach its server (spec/10 §
// Host registration). Whoever answers there is sent the host's key and is then
// obeyed, so the address must be one nobody on the network can read or stand in
// for: TLS anywhere, or plain http/ws on this machine only. Every address the
// host dials for its server (its configured one, a relay, one the server
// names) is built by `vetServerAddress`.

/**
 * Set to `1` in the host's own environment to allow plain http/ws to a server
 * on another machine. Read from the process environment only: the installer
 * carries it into the service unit, and nothing the server sends can set it.
 */
export const PLAIN_HTTP_OPT_IN = 'PATCH_ALLOW_PLAIN_HTTP_SERVER';

declare const vetted: unique symbol;
/** An address that passed `vetServerAddress`. */
export type ServerAddress = string & { readonly [vetted]: true };

/** The address is not one this host will dial; the message says why and what allows it. */
export class ServerAddressRefused extends Error {
  override readonly name = 'ServerAddressRefused';
}

const TLS = new Set(['https:', 'wss:']);
const PLAIN = new Set(['http:', 'ws:']);

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname);
}

/** `address` as one this host may dial, or a `ServerAddressRefused` naming it and the reason. */
export function vetServerAddress(address: string, env: NodeJS.ProcessEnv): ServerAddress {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new ServerAddressRefused(`Server address ${JSON.stringify(address)} is not a URL.`);
  }
  if (TLS.has(url.protocol)) return address as ServerAddress;
  if (!PLAIN.has(url.protocol)) {
    throw new ServerAddressRefused(
      `Server address ${address} is refused: ${url.protocol}// is not a scheme a Patch server is reached on. Use https:// or wss://.`,
    );
  }
  if (isLoopback(url.hostname) || env[PLAIN_HTTP_OPT_IN] === '1') return address as ServerAddress;
  throw new ServerAddressRefused(
    `Server address ${address} is refused: it is unencrypted and not on this computer, so this host's key ` +
      `would cross the network readable and anyone there could answer as the server. ` +
      `Use an https:// or wss:// address. To allow this address anyway, set ${PLAIN_HTTP_OPT_IN}=1 ` +
      `in the host's own environment: run the installer again as \`${PLAIN_HTTP_OPT_IN}=1 ./install\`.`,
  );
}

/** The WebSocket address of the server whose HTTP address is `http`. It is vetted where it is dialled. */
export function wsAddressOf(http: string): string {
  const u = new URL(http);
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/ws`;
  return u.toString();
}
