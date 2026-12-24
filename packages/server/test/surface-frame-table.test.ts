import { describe, expect, it } from 'vitest';
import { EVENT_DIRECTIONS, sentBy, type WireEventType } from '@patch/wire';
import { surfaceFrameTable, type SurfaceFramesDeps } from '../src/ws/surface-frames/index.js';

/** Answered by the server's queue, so handled only when one is configured. */
const QUEUE_FRAMES = ['chat.unqueue_request', 'chat.edit_queued_request', 'chat.promote_request'];

/** Taken apart by `SurfaceFrames` itself: it runs the frame inside, which has a handler of its own. */
const CHANGE = 'change';

describe('surface frame table', () => {
  it('handles exactly the frame types the wire declares a surface may send', () => {
    const table = surfaceFrameTable({ serverQueue: {} } as unknown as SurfaceFramesDeps);
    const declared = (Object.keys(EVENT_DIRECTIONS) as WireEventType[]).filter(
      (type) => sentBy('surface', type) && type !== CHANGE,
    );
    expect(Object.keys(table).sort()).toEqual(declared.sort());
  });

  it('refuses the queue controls when no server queue is configured', () => {
    const table = surfaceFrameTable({} as unknown as SurfaceFramesDeps);
    expect(QUEUE_FRAMES.filter((type) => type in table)).toEqual([]);
  });

  it('takes no folder trust from a socket: that is the account-only REST route', () => {
    expect(sentBy('surface', 'chat.trust_folder_request')).toBe(false);
    expect(sentBy('surface', 'chat.untrust_folder_request')).toBe(false);
  });
});
