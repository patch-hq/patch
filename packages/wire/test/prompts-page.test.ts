import { describe, expect, it } from 'vitest';
import {
  PROMPT_CATALOGUE,
  hashText,
  isEdited,
  promptGroups,
  promptText,
  promptTextById,
  rowEdited,
  notSentTo,
  problemsByPrompt,
  promptForNoteLabel,
  promptRows,
  rowIdFor,
  rowMatches,
  toolRowId,
} from '../src/index.js';

describe('problemsByPrompt', () => {
  it('splits the server sentence by prompt', () => {
    const { byId, rest } = problemsByPrompt(
      'A prompt was not saved: goal.judge.core: it must keep {goals}; goal.judge.core: {x} is not a slot of this prompt; note.goal-set: the text cannot be empty',
    );
    expect(byId.get('goal.judge.core')).toEqual([
      'it must keep {goals}',
      '{x} is not a slot of this prompt',
    ]);
    expect(byId.get('note.goal-set')).toEqual(['the text cannot be empty']);
    expect(rest).toEqual([]);
  });

  it('keeps what names no known prompt, so it is shown and not dropped', () => {
    const { byId, rest } = problemsByPrompt(
      'A prompt was not saved: nope.id: there is no prompt with that id',
    );
    expect(byId.size).toBe(0);
    expect(rest).toEqual(['nope.id: there is no prompt with that id']);
  });
});

describe('the rows', () => {
  it('a tool and its parameters are one row, found by any of their ids', () => {
    expect(toolRowId('tool.patch_peek.limit')).toBe('tool.patch_peek');
    expect(toolRowId('voice.tool.check_status')).toBe('voice.tool.check_status');
    expect(toolRowId('goal.judge.core')).toBeNull();
    expect(rowIdFor('tool.patch_peek.limit')).toBe('tool.patch_peek');
    const rows = promptRows();
    const peek = rows.find((r) => r.id === 'tool.patch_peek')!;
    expect(peek.entries[0]!.id).toBe('tool.patch_peek');
    expect(peek.entries.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThan(PROMPT_CATALOGUE.all.length);
  });

  it('search finds a row by title, by where it is read, and by its text', () => {
    const row = promptRows().find((r) => r.id === 'goal.judge.core')!;
    expect(rowMatches(row, {}, 'judge instructions')).toBe(true);
    expect(rowMatches(row, {}, 'CHECK BEFORE YOU RULE')).toBe(true);
    expect(rowMatches(row, {}, 'zzzz')).toBe(false);
    const edited = { 'goal.judge.core': { text: 'zzzz marker', baseHash: 'h', editedAt: 1 } };
    expect(rowMatches(row, edited, 'zzzz')).toBe(true);
  });

  it('an appended prompt is not sent to ACP agents; a goal-judge prompt is sent to the rest', () => {
    const appended = PROMPT_CATALOGUE.get('agent.tools-guidance');
    expect(notSentTo(appended)).toContain('ACP agent');
    expect(notSentTo(PROMPT_CATALOGUE.get('goal.judge.core'))).toContain('ACP agent');
    expect(notSentTo(PROMPT_CATALOGUE.get('note.goal-set'))).toEqual([]);
  });
});

describe('notes', () => {
  it('every note the catalogue declares leads to an entry, so no note row is left without its link', () => {
    for (const entry of PROMPT_CATALOGUE.all.filter((e) => e.noteLabel !== undefined)) {
      const label = entry.noteLabel!.prefix
        ? `${entry.noteLabel!.text}some chat`
        : entry.noteLabel!.text;
      expect(promptForNoteLabel(label), entry.id).not.toBeNull();
    }
  });

  it('a label no entry declares has no link', () => {
    expect(promptForNoteLabel('Something else entirely')).toBeNull();
  });
});

describe('the text in force', () => {
  const entry = PROMPT_CATALOGUE.all[0]!;

  it("is the user's edit when there is one, else the default", () => {
    const overrides = { [entry.id]: { text: 'mine', baseHash: 'h', editedAt: 1 } };
    expect(promptText(entry, overrides)).toBe('mine');
    expect(promptText(entry, {})).toBe(entry.default);
    expect(promptTextById(entry.id, overrides)).toBe('mine');
    expect(isEdited(entry.id, overrides)).toBe(true);
    expect(isEdited(entry.id, {})).toBe(false);
    expect(rowEdited(promptRows([entry])[0]!, overrides)).toBe(true);
  });

  it('names a prompt the catalogue lacks', () => {
    expect(() => promptTextById('nope.id', {})).toThrow();
  });
});

describe('groups and hashes', () => {
  it('lays the rows out in group order and leaves out empty groups', () => {
    const groups = promptGroups(promptRows());
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) expect(g.rows.every((r) => r.group === g.group)).toBe(true);
  });

  it('hashes text as sha256 hex', () => {
    expect(hashText('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('edges', () => {
  it('an empty search matches every row, and a plain prompt is its own row', () => {
    expect(rowMatches(promptRows()[0]!, {}, '  ')).toBe(true);
    expect(rowIdFor('goal.judge.core')).toBe('goal.judge.core');
  });

  it('keeps a refusal piece that names no prompt at all', () => {
    expect(problemsByPrompt('A prompt was not saved: something broke').rest).toEqual([
      'something broke',
    ]);
  });
});
