import { describe, expect, it } from 'vitest';
import { PROMPT_CATALOGUE } from '@patch/wire';
import {
  notSentTo,
  problemsByPrompt,
  promptForNoteLabel,
  promptRows,
  rowIdFor,
  rowMatches,
  toolRowId,
  wordDiff,
} from '../lib/prompts.js';

describe('wordDiff', () => {
  it('is all same for equal text', () => {
    expect(wordDiff('a b c', 'a b c')).toEqual([{ kind: 'same', text: 'a b c' }]);
  });

  it('marks the words an edit removes and adds, keeping whitespace', () => {
    expect(wordDiff('keep going now', 'keep going later')).toEqual([
      { kind: 'same', text: 'keep going ' },
      { kind: 'removed', text: 'now' },
      { kind: 'added', text: 'later' },
    ]);
  });

  it('handles an emptied text and a text from nothing', () => {
    expect(wordDiff('a b', '')).toEqual([{ kind: 'removed', text: 'a b' }]);
    expect(wordDiff('', 'a b')).toEqual([{ kind: 'added', text: 'a b' }]);
  });

  it('rebuilds both texts from its parts', () => {
    const from = 'You are judging whether a goal\nhas been met.';
    const to = 'You are judging whether the goal\nhas not been met yet.';
    const parts = wordDiff(from, to);
    expect(
      parts
        .filter((p) => p.kind !== 'added')
        .map((p) => p.text)
        .join(''),
    ).toBe(from);
    expect(
      parts
        .filter((p) => p.kind !== 'removed')
        .map((p) => p.text)
        .join(''),
    ).toBe(to);
  });
});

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
