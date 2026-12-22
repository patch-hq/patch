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

/** WebSockets one address may hold open at once. */
export const SOCKETS_PER_ADDRESS = 100;
/** WebSocket upgrades one address may ask for in a minute. */
export const UPGRADES_PER_MINUTE = 120;

/** Callers the rate limiter remembers; the least recently seen is forgotten first. */
export const RATE_LIMIT_KEYS = 10_000;
