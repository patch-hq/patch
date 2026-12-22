// The one frame the app shows agent- or host-authored content in (spec/14 §
// Viewing files). It is always sandboxed without `allow-same-origin`, and no
// caller can change that; eslint refuses a raw <iframe> anywhere else.

import type { CSSProperties, JSX, Ref } from 'react';
import { contentSandbox } from '../lib/contentFrame.js';

type Content = { src: string; srcDoc?: never } | { srcDoc: string; src?: never };

type Props = Content & {
  /** The frame's accessible name. Not a `title`, which pops a tooltip while the pointer is over the page. */
  label: string;
  /** `false` for a document that needs no script of its own. */
  scripts?: boolean;
  ref?: Ref<HTMLIFrameElement>;
  className?: string;
  style?: CSSProperties;
  loading?: 'lazy';
  onLoad?: () => void;
  'data-testid'?: string;
};

export function SandboxedFrame({ scripts = true, label, ...frame }: Props): JSX.Element {
  return <iframe {...frame} aria-label={label} sandbox={contentSandbox(scripts)} />;
}
