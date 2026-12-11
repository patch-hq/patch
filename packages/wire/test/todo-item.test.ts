import { describe, expect, it } from 'vitest';
import { todoItemFrom } from '../src/todo-item.js';

const ref = { id: 'a1', name: 'shot.png', mimeType: 'image/png', kind: 'image' as const };

describe('todoItemFrom', () => {
  it('is a pending item carrying its text', () => {
    expect(todoItemFrom('write tests', [])).toEqual({ text: 'write tests', status: 'pending' });
  });

  it('carries attachment refs', () => {
    expect(todoItemFrom('look', [ref]).attachments).toEqual([ref]);
  });

  it('names a files-only item after its files', () => {
    expect(todoItemFrom('', [ref, { ...ref, id: 'a2', name: 'b.txt' }]).text).toBe(
      'shot.png, b.txt',
    );
  });
});
