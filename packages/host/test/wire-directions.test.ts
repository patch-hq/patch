// Every frame type this package builds is one the wire lets a host send (EVENT_DIRECTIONS): the
// server refuses any other, which would break the feature that sent it for every host.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EVENT_DIRECTIONS, sentBy, type WireEventType } from '@patch/wire';

/** Built here and handed to this host's own code, never put on the link. */
const LOCAL_ONLY: ReadonlySet<string> = new Set([
  // A spawn's first prompt, given to the chat's own intake.
  'chat.input',
  // The move the call registry applies to a call it already holds.
  'call.command',
]);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith('.ts') && !entry.name.includes('.test.') ? [path] : [];
  });
}

describe('the frame types the host builds', () => {
  it('are all types a host may send', () => {
    // `type: 'x'` as a value; `{ type: 'x' }>` is a type argument, not a frame.
    const built = /\btype:\s*'([\w.-]+)'(?!\s*}\s*>)/g;
    const refused = new Set<string>();
    for (const file of sources(join(import.meta.dirname, '../src'))) {
      for (const [, type] of readFileSync(file, 'utf8').matchAll(built)) {
        if (!(type! in EVENT_DIRECTIONS) || LOCAL_ONLY.has(type!)) continue;
        if (!sentBy('host', type as WireEventType)) refused.add(type!);
      }
    }
    expect([...refused]).toEqual([]);
  });
});
