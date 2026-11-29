// The account's time zone on this host (`SharedSettings.timezone`, spec/01 §
// Settings): the one zone every time an agent or the voice is shown is told in
// (spec/07 § Times in what the voice and the Manager read). It arrives with
// each settings snapshot. A host that has not been given one says so rather
// than telling times in a zone nobody chose.

let zone = '';

/** Take the zone from a settings snapshot ('' while no surface has set one). */
export function setAccountTimeZone(timeZone: string): void {
  zone = timeZone;
}

export function accountTimeZone(): string {
  if (zone === '') {
    throw new Error(
      'The account time zone is not set. Set it in Settings → Account, or `patch settings set timezone <zone>`.',
    );
  }
  return zone;
}
