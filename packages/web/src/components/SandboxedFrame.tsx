// The one frame the app shows agent- or host-authored content in (spec/14 §
// Viewing files). It is always sandboxed without `allow-same-origin`, and no
// caller can change that; eslint refuses a raw <iframe> anywhere else.

import type { CSSProperties, JSX, Ref } from 'react';
import { contentSandbox, type Narrowed } from '../lib/contentFrame.js';

type Content = { src: string; srcDoc?: never } | { srcDoc: string; src?: never };

type Props = Content &
  Narrowed & {
    /** The frame's accessible name. Not a `title`, which pops a tooltip while the pointer is over the page. */
    label: string;
    ref?: Ref<HTMLIFrameElement>;
    className?: string;
    style?: CSSProperties;
    loading?: 'lazy';
    onLoad?: () => void;
    'data-testid'?: string;
  };

export function SandboxedFrame({ scripts, popups, label, ...frame }: Props): JSX.Element {
  return <iframe {...frame} aria-label={label} sandbox={contentSandbox({ scripts, popups })} />;
}
