/**
 * One `Intl.DateTimeFormat` per zone, made the first time it is asked for: building one costs far
 * more than using it, and finding a job's next run reads a zone's clock thousands of times. Throws,
 * and keeps nothing, for a zone this runtime does not know.
 */
export function zoneFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): (timeZone: string) => Intl.DateTimeFormat {
  const made = new Map<string, Intl.DateTimeFormat>();
  return (timeZone) => {
    const held = made.get(timeZone);
    if (held) return held;
    const format = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    made.set(timeZone, format);
    return format;
  };
}
