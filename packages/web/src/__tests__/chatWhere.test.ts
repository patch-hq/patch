// spec/04 § Spawn: the same folder string on two hosts is two different directories,
// so a chat's tab says which host it is running on.
import { describe, expect, it } from 'vitest';
import { chatWhere } from '../lib/chatWhere.js';

describe('chatWhere', () => {
  it('names the folder and the host', () => {
    expect(chatWhere('/work/proj', 'beta-box', false)).toBe('proj · beta-box');
  });

  it('leaves out a host with no name and a folder that is nowhere', () => {
    expect(chatWhere('/work/proj', '', false)).toBe('proj');
    expect(chatWhere('.', 'beta-box', false)).toBe('beta-box');
  });

  it('names neither for a special thread, which is not tied to a folder', () => {
    expect(chatWhere('/work/proj', 'beta-box', true)).toBe('');
  });
});
