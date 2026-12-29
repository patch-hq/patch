// Every size, count and deadline the server holds a caller to before and just
// after it signs in. One table, so a limit is changed in one place and a
// refusal can name the number it enforced.

const KIB = 1024;
const MIB = 1024 * KIB;

/** A JSON request body on a route that names no limit of its own. */
export const JSON_BODY_BYTES = MIB;

/**
 * The largest WebSocket message taken from a socket, by who is on it. A hello
 * is a credential and a few version strings (under 4 KiB), so a socket that has
 * not signed in is held to `preSignIn`. A host's largest frame is a raw
 * artifact: base64 of a 50 MB file (70 MiB) inside its JSON envelope.
 */
export const FRAME_BYTES = {
  preSignIn: 64 * KIB,
  surface: 8 * MIB,
  device: MIB,
  audio: MIB,
  host: 72 * MIB,
} as const;
export type FrameKind = keyof typeof FRAME_BYTES;

/** Frames held for a socket while its credential is being checked. */
export const PRE_SIGN_IN_FRAMES = 50;
/** Closes a socket that sent more than `PRE_SIGN_IN_FRAMES` before it was signed in. */
export const CLOSE_PRE_SIGN_IN_OVERFLOW = 4413;

/** How long a new socket has to send its hello. */
export const HANDSHAKE_DEADLINE_MS = 5_000;

/** How long a relayed device has, after its handshake, to show a credential before its place is given up. */
export const RELAY_SIGN_IN_DEADLINE_MS = 60_000;
/**
 * Bytes a relayed device may have waiting in the tunnel before it shows one. More
 * than any sign-in request needs, because a signed-in app's first upload on a new
 * connection starts arriving while its credential is still being checked.
 */
export const RELAY_PRE_SIGN_IN_BYTES = 4 * MIB;

/**
 * Guesses a typed pairing code answers: from one caller (a relayed device, or
 * an address), and from everyone. One caller cannot spend another's code; the
 * total is what bounds guessing, about one in 28,000 against its 28.6 million.
 */
export const PAIR_CODE_GUESSES_PER_CALLER = 5;
export const PAIR_CODE_GUESSES = 1000;
/** Typed-code requests one caller may make in a minute, on each of the two routes. */
export const PAIR_CODE_REQUESTS_PER_MINUTE = 20;

/**
 * All relayed devices whose relay does not say which share an address may together
 * make this many times one caller's requests to a route.
 */
export const RELAYED_TOTAL_FACTOR = 5;

/** WebSockets one address may hold open at once. */
export const SOCKETS_PER_ADDRESS = 100;
/** WebSocket upgrades one address may ask for in a minute. */
export const UPGRADES_PER_MINUTE = 120;

/**
 * The rolling time over which fires are counted against a fire budget, a job's
 * or a subscription's (`DEFAULT_FIRE_BUDGET` in `@patch/wire` unless the job
 * sets its own): what stops one webhook starting agent work without end.
 */
export const FIRE_BUDGET_WINDOW_MS = 60 * 60 * 1000;

/** Callers the rate limiter remembers; the least recently seen is forgotten first. */
export const RATE_LIMIT_KEYS = 10_000;
