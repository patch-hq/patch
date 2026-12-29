import { describe, expect, it, onTestFinished } from 'vitest';
import { render } from '@testing-library/react';
import { CONTENT_SANDBOX } from '@patch/wire';
import { SandboxedFrame } from '../components/SandboxedFrame.js';
import { createContentFrame } from '../lib/contentFrame.js';

const sandboxOf = (ui: React.JSX.Element): string | null =>
  render(ui).container.querySelector('iframe')!.getAttribute('sandbox');

describe('the frame agent- and host-authored content is shown in', () => {
  it('is sandboxed with the one value, in React and out of it', () => {
    expect(sandboxOf(<SandboxedFrame src="/a" label="a" />)).toBe(CONTENT_SANDBOX);
    expect(sandboxOf(<SandboxedFrame srcDoc="<p>a</p>" label="a" />)).toBe(CONTENT_SANDBOX);
    expect(createContentFrame().getAttribute('sandbox')).toBe(CONTENT_SANDBOX);
  });

  it('can only be narrowed: a document with no script of its own runs none', () => {
    expect(sandboxOf(<SandboxedFrame src="/a" label="a" scripts={false} />)).toBe(
      'allow-popups allow-popups-to-escape-sandbox',
    );
  });

  it('opens no window itself in the desktop app, unless it has no script to open one with', () => {
    const shell = window as unknown as { patch?: unknown };
    shell.patch = {};
    onTestFinished(() => {
      delete shell.patch;
    });
    expect(sandboxOf(<SandboxedFrame src="/a" label="a" />)).toBe('allow-scripts');
    expect(createContentFrame().getAttribute('sandbox')).toBe('allow-scripts');
    expect(sandboxOf(<SandboxedFrame src="/a" label="a" scripts={false} />)).toBe(
      'allow-popups allow-popups-to-escape-sandbox',
    );
  });

  it('never shares the app’s origin, whatever a caller passes', () => {
    const smuggled = { sandbox: 'allow-scripts allow-same-origin' } as object;
    expect(sandboxOf(<SandboxedFrame src="/a" label="a" {...smuggled} />)).toBe(CONTENT_SANDBOX);
  });
});
