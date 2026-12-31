/** `image.<ext>` from a media type or data: URI; anything else is a png. */
export function imageFileName(typeOrUrl: string): string {
  const m = /^(?:data:)?image\/([a-z0-9.+-]+)/i.exec(typeOrUrl);
  const sub = m?.[1]?.toLowerCase() ?? 'png';
  return `image.${sub === 'jpeg' ? 'jpg' : sub === 'svg+xml' ? 'svg' : sub}`;
}
