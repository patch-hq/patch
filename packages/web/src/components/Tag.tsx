import type { HTMLAttributes, JSX } from 'react';

export type TagTone = 'accent' | 'waiting' | 'permission' | 'danger';

/** A static label; the look is `.tag` in primitives/tag.css. */
export function Tag({
  tone,
  className,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & { tone?: TagTone | undefined }): JSX.Element {
  const classes = ['tag', tone === undefined ? '' : `tag-${tone}`, className ?? ''];
  return <span className={classes.filter(Boolean).join(' ')} {...rest} />;
}
