// A file opens as its own tab; a .docx opens as the .md it converts to
// (spec/14 § Jobs view Edit-skill link, § Document editor).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/rest.js';
import { openFile } from '../lib/openFile.js';
import { findByRef } from '../model/select.js';
import { useLayoutStore } from '../stores/layoutStore.js';
import { useUiStore } from '../stores/uiStore.js';
import { chat, file, group, layout } from './layoutFixtures.js';

const store = () => useLayoutStore.getState();
const target = (path: string) => ({ chatId: 'chat-a', path, name: path });

beforeEach(() => {
  vi.restoreAllMocks();
  store().load(layout(group('g1', [chat('chat-a')]), 'g1'));
});

describe('openFile', () => {
  it('opens the file as its own tab', async () => {
    await openFile(target('.claude/skills/plant.md'));
    expect(findByRef(store(), file('chat-a', '.claude/skills/plant.md'))).toBeDefined();
  });

  it('with intent tab keeps the tab that was active', async () => {
    await openFile(target('first.md'));
    await openFile(target('second.md'), 'tab');
    expect(findByRef(store(), file('chat-a', 'first.md'))).toBeDefined();
    expect(findByRef(store(), file('chat-a', 'second.md'))).toBeDefined();
  });

  it('opens the converted .md for a .docx, never the .docx', async () => {
    vi.spyOn(api, 'convertDocx').mockResolvedValue({ mdPath: 'r.md', warnings: [], reused: false });
    await openFile(target('r.docx'));
    expect(findByRef(store(), file('chat-a', 'r.md'))).toBeDefined();
    expect(findByRef(store(), file('chat-a', 'r.docx'))).toBeUndefined();
  });

  it('says so when the conversion fails and opens nothing', async () => {
    vi.spyOn(api, 'convertDocx').mockRejectedValue(new Error('boom'));
    await openFile(target('r.docx'));
    expect(useUiStore.getState().errors.some((e) => e.detail === 'boom')).toBe(true);
    expect(findByRef(store(), file('chat-a', 'r.docx'))).toBeUndefined();
  });
});
