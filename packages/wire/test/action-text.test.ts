import { describe, it, expect } from 'vitest';
import { splitActionText, parseAskHuman } from '../src/index.js';

const anywhere = (): boolean => true;

describe('splitActionText', () => {
  it('splits a device-code login into text, link and code', () => {
    const segs = splitActionText(
      'Open https://device.sso.eu-west-2.amazonaws.com/?user_code=ABCD-EFGH. Enter ABCD-EFGH to approve',
      anywhere,
    );
    expect(segs.filter((s) => s.kind === 'link')).toEqual([
      {
        kind: 'link',
        text: 'https://device.sso.eu-west-2.amazonaws.com/?user_code=ABCD-EFGH',
        href: 'https://device.sso.eu-west-2.amazonaws.com/?user_code=ABCD-EFGH',
      },
    ]);
    expect(segs.filter((s) => s.kind === 'code')).toEqual([{ kind: 'code', text: 'ABCD-EFGH' }]);
    expect(segs.map((s) => s.text).join('')).toBe(
      'Open https://device.sso.eu-west-2.amazonaws.com/?user_code=ABCD-EFGH. Enter ABCD-EFGH to approve',
    );
  });
  it('drops the backticks around a link or code written as markdown', () => {
    expect(
      splitActionText('Sign in at `https://example.com/login` and enter `WDJB-MJHT`', anywhere),
    ).toEqual([
      { kind: 'text', text: 'Sign in at ' },
      { kind: 'link', text: 'https://example.com/login', href: 'https://example.com/login' },
      { kind: 'text', text: ' and enter ' },
      { kind: 'code', text: 'WDJB-MJHT' },
    ]);
  });
  it('leaves plain prose, lowercase hyphenations and dates alone', () => {
    expect(splitActionText('plug in the well-known 2026-10-20 cable', anywhere)).toEqual([
      { kind: 'text', text: 'plug in the well-known 2026-10-20 cable' },
    ]);
    expect(splitActionText('', anywhere)).toEqual([]);
  });
});

describe('parseAskHuman', () => {
  it('reads task and optional why, rejects other shapes', () => {
    expect(parseAskHuman({ task: 'a', why: 'b' })).toEqual({ task: 'a', why: 'b' });
    expect(parseAskHuman({ task: 'a' })).toEqual({ task: 'a' });
    expect(parseAskHuman({ questions: [] })).toBeNull();
    expect(parseAskHuman(undefined)).toBeNull();
  });
});

import { isGroupableToolCall } from '../src/index.js';
describe('isGroupableToolCall for patch_ask_human', () => {
  it('keeps a well-formed request out of a run, groups a malformed one', () => {
    expect(isGroupableToolCall('mcp__patch__patch_ask_human', { task: 'sign in' })).toBe(false);
    expect(isGroupableToolCall('patch_ask_human', { task: 'sign in' })).toBe(false);
    expect(isGroupableToolCall('patch_ask_human', {})).toBe(true);
  });
});

describe('isGroupableToolCall for patch_agent', () => {
  it('keeps an agent start out of a run however the tool is named', () => {
    for (const t of [
      'patch_agent',
      'mcp__patch__patch_agent',
      'patch_delegate',
      'mcp__patch__patch_delegate',
    ]) {
      expect(isGroupableToolCall(t, { prompt: 'x' })).toBe(false);
    }
  });
});

describe('isGroupableToolCall for file cards', () => {
  it('keeps view_file and link_file out of runs, bare or mcp-prefixed', () => {
    for (const t of ['view_file', 'mcp__patch__view_file', 'link_file', 'mcp__patch__link_file']) {
      expect(isGroupableToolCall(t, { file_path: '/x' })).toBe(false);
    }
  });
});
