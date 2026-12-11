// The Chats header's controls (spec/15 ## Chats tab § Header): each has its own tap area of at least
// TAP_TARGET, side by side, never overlapping its neighbour. Fixed sizes, so true at every font scale.

import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { renderRN, findAllHost, byType } from './testUtils/render';
import { ChatsHeader } from '../src/components/chats/ChatsHeader';
import { usePresenceStore } from '../src/stores/presenceStore';
import { TAP_TARGET } from '../src/lib/theme';

beforeEach(() => {
  usePresenceStore.setState({ connection: 'connected', hosts: [] });
});

function controls(searching: boolean): Array<Record<string, unknown>> {
  const r = renderRN(
    <ChatsHeader
      searching={searching}
      query=""
      onQuery={() => {}}
      onOpenSearch={() => {}}
      onCloseSearch={() => {}}
      menuOpen={false}
      onToggleMenu={() => {}}
    />,
  );
  return findAllHost(r.root, byType('Pressable')).map((p) => {
    expect(p.props['hitSlop']).toBeUndefined();
    return p.props['style'] as Record<string, unknown>;
  });
}

describe('Chats header tap areas', () => {
  it.each([false, true])(
    'searching=%s: every control is at least TAP_TARGET square, with no negative margin',
    (searching) => {
      const styles = controls(searching);
      expect(styles.length).toBe(searching ? 1 : 4);
      for (const s of styles) {
        expect(s['width']).toBeGreaterThanOrEqual(TAP_TARGET);
        expect(s['height']).toBeGreaterThanOrEqual(TAP_TARGET);
        for (const k of ['margin', 'marginLeft', 'marginRight', 'marginHorizontal']) {
          expect((s[k] as number | undefined) ?? 0).toBeGreaterThanOrEqual(0);
        }
      }
    },
  );
});
