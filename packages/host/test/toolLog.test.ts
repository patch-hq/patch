// The tool log (Settings → Activity): every cross-chat tool call is one outbox
// event, kept by the server like everything else it records.

import { describe, it, expect } from 'vitest';
import { isOutboxEvent } from '@patch/wire';
import { toolLogEvent } from '../src/toolLog.js';

describe('toolLogEvent', () => {
  it('wraps an entry in a frame the outbox keeps', () => {
    const entry = { ts: 1, tool: 'patch_peek', durationMs: 1, ok: true };
    const event = toolLogEvent(entry);
    expect(event).toEqual({ type: 'patch.tool_log.entry', entry });
    expect(isOutboxEvent(event)).toBe(true);
  });
});
