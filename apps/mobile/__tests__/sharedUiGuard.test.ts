// One owner per UI responsibility. A floating layer is mounted by `ui/Overlay`; a system dialog
// is raised by `lib/dialogs`; a spinner is `ui/Spinner`; the system navigation bar is never hidden.
// A new entry in an allowlist needs a reason that names why the shared piece cannot serve it.

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, relative } from 'node:path';

const ROOT = resolve(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

const FILES = ['app', 'src'].flatMap((d) => sources(join(ROOT, d)));

/** Files whose code (comments aside) matches `pattern`, as paths under apps/mobile. */
function using(pattern: RegExp): string[] {
  return FILES.filter((f) => {
    const code = readFileSync(f, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    return pattern.test(code);
  })
    .map((f) => relative(ROOT, f))
    .sort();
}

describe('shared UI', () => {
  it('mounts a <Modal> only in Overlay and the full-screen viewers and editors', () => {
    expect(using(/<Modal\b/)).toEqual([
      'src/components/ArtifactViewer.tsx',
      'src/components/ImageAnnotatorModal.tsx',
      'src/components/MessageTextViews.tsx', // the full-screen edit and select views
      'src/components/browser/BrowserOpenView.tsx',
      'src/components/chat/timeline/ZoomableImageViewer.tsx',
      'src/components/settings/ReportProblemSection.tsx', // the full-screen log preview
      'src/components/ui/Overlay.tsx',
    ]);
  });

  it('raises a system dialog only from lib/dialogs', () => {
    expect(using(/\bAlert\.alert\(/)).toEqual(['src/lib/dialogs.ts']);
  });

  it('shows no ActivityIndicator: a spinner is ui/Spinner', () => {
    expect(using(/\bActivityIndicator\b/)).toEqual([]);
  });

  it('never hides the system navigation bar', () => {
    expect(using(/expo-navigation-bar|setVisibilityAsync|setBehaviorAsync/)).toEqual([]);
    expect(readFileSync(join(ROOT, 'package.json'), 'utf8')).not.toContain('expo-navigation-bar');
  });
});
