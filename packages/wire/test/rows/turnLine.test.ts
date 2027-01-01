import { describe, expect, it } from 'vitest';
import { triggerLineOf, userTurnLine } from '../../src/rows/index.js';

describe('userTurnLine', () => {
  it('reads no source from a machine turn’s words', () => {
    for (const content of ['[wake] check CI', '[watch] 1 chat changed', '2 chats finished.']) {
      expect(userTurnLine({ content, origin: 'machine' })).toEqual({
        type: 'trigger',
        source: 'automated',
        detail: content,
        body: content,
      });
    }
  });

  it('is an automated trigger for a machine turn with no tag, and a job one for a job fire', () => {
    expect(userTurnLine({ content: 'hello', origin: 'machine' })).toMatchObject({
      source: 'automated',
    });
    expect(userTurnLine({ content: 'run it', jobTrigger: true })).toMatchObject({ source: 'job' });
  });

  it('is nothing for a person’s message', () => {
    expect(userTurnLine({ content: '[wake] hi', origin: 'user' })).toBeNull();
    expect(userTurnLine({ content: 'hi' })).toBeNull();
  });

  it('reads a machine turn that starts with a sender tag as an automatic turn, not a send', () => {
    const content = '[from Release notes; chat 01X] ready';
    expect(userTurnLine({ content, origin: 'machine' })).toMatchObject({ source: 'automated' });
    expect(userTurnLine({ content, jobTrigger: true })).toMatchObject({ source: 'job' });
  });

  it('names no Pad from a message’s own words', () => {
    expect(userTurnLine({ content: '[Pad] moved the header', origin: 'machine' })).toMatchObject({
      source: 'automated',
    });
  });
});

describe('triggerLineOf', () => {
  it('names a Pad, a view and an MCP app from the source the server stamped', () => {
    expect(triggerLineOf({ panel: { kind: 'pad', padId: 'p', name: 'Checkout' } }, 'b')).toEqual({
      type: 'trigger',
      source: 'pad',
      detail: 'Checkout',
      body: 'b',
    });
    expect(triggerLineOf({ panel: { kind: 'view', viewId: 'v' } }, 'b')).toEqual({
      type: 'trigger',
      source: 'automated',
      body: 'b',
    });
    expect(
      triggerLineOf({ panel: { kind: 'mcp-app', server: 'weather', tool: 'forecast' } }, 'b'),
    ).toEqual({
      type: 'trigger',
      source: 'automated',
      detail: 'weather · forecast',
      body: 'b',
    });
  });
});
