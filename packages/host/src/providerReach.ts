// Whether a provider's API can be reached from this machine at all. Any HTTP answer, whatever its
// status, means the network gets there; only a request that never gets one (no route, refused,
// no DNS, timed out) is unreachable.

const LOOK_TIMEOUT_MS = 5_000;

export async function providerReachable(origin: string): Promise<boolean> {
  try {
    await fetch(origin, { method: 'HEAD', signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) });
    return true;
  } catch {
    return false;
  }
}
