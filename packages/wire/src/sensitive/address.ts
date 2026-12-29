// The one rule for a secret in what a card shows (spec/10 § Agent permissions). A card stays in the chat's
// transcript, so a secret is left out and its name shown, but never anything that says what will happen.

export const VALUE_HIDDEN = '(value hidden)';

const NAMED_AS_SECRET =
  /(^key|secret|token|password|passwd|passphrase|signature|(api|private|access|secret)[-_]?key|credential|authorization|cookie)s?$/i;
/** Letters and digits with nothing in them a shell, a path or an option would need, or a JWT. */
const OPAQUE = /^(?=.*\d)(?=.*[a-z])(?:[\w+=~-]|%3D){16,}$|^eyJ[\w-]+\.[\w-]+\.[\w-]*$/i;

/** Whether it reads as text: a space or a slash, or more words than the prefix of a token has. */
const isProse = (value: string): boolean =>
  /%(?:0.|20|2f)/i.test(value) ||
  value.split(/%..|[^a-z\d]+/i).filter((word) => /^[a-z]{2,}$/i.test(word)).length > 2;

const isOpaque = (value: string): boolean => OPAQUE.test(value) && !isProse(value);

/** Only when both its name and its form say so: in doubt a person sees it. */
export const isSecret = (name: string, value: string): boolean =>
  NAMED_AS_SECRET.test(name) && isOpaque(value);

/** An address as it was sent, without its password or a secret in its query or fragment. Any other text is returned as it is. */
export function addressWords(said: string): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(said)) return said;
  return said
    .replace(
      /^([^/]*\/\/)([^/\\?#:]*)(:?)([^/\\?#]*)@/,
      (_, scheme: string, user: string, colon: string, password: string) =>
        [
          scheme,
          isOpaque(user) ? VALUE_HIDDEN : user,
          colon,
          password === '' || isProse(password) ? password : VALUE_HIDDEN,
          '@',
        ].join(''),
    )
    .replace(
      /([?&#])([^=?&#]+)=([^?&#]*)/g,
      (sent: string, before: string, name: string, value: string) =>
        isSecret(name, value) ? `${before}${name}=${VALUE_HIDDEN}` : sent,
    );
}
