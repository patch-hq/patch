// What the device check will sign (spec/10 § Device check). A page asks for a signature and
// names what it is for; both are the page's text, so they are held to a shape here, once,
// before any key sees them. The check key signs a check message and nothing else.

/** How every message the server makes for a check begins. */
export const CHECK_PREFIX = 'patch-check 1\n';

/** A message is seven short lines; the subject is a hash. */
const MAX_MESSAGE_BYTES = 2048;
const MAX_TITLE_CHARS = 100;

export function checkMessage(message: unknown): string {
  if (typeof message !== 'string' || !message.startsWith(CHECK_PREFIX)) {
    throw new Error('The check signs only the server’s check message.');
  }
  if (Buffer.byteLength(message, 'utf8') > MAX_MESSAGE_BYTES || message.includes('\0')) {
    throw new Error('That check message is not the size or shape the server makes.');
  }
  return message;
}

/** The title shown in the system's window: one line of text with no control or direction marks, cut to fit. */
export function checkTitle(what: unknown): string {
  const title =
    typeof what === 'string'
      ? what
          .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
          .trim()
      : '';
  if (title === '') throw new Error('The check needs a short title of what is being approved.');
  return Array.from(title).slice(0, MAX_TITLE_CHARS).join('');
}
