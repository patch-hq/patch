import { describe, it, expect } from 'vitest';
import { CLOSE_SERVER_RESTARTING } from '@patch/wire';
import { classifyDrop, describeDrop } from '../src/linkDropCause.js';

describe('classifyDrop', () => {
  it('calls a planned server close a server restart', () => {
    expect(classifyDrop(CLOSE_SERVER_RESTARTING).cause).toBe('server-restart');
    expect(classifyDrop(1001).cause).toBe('server-restart');
    expect(describeDrop(classifyDrop(1001))).toBe('server restarting (planned)');
  });
  it('leaves any other drop unexplained', () => {
    const drop = classifyDrop(1006, 5);
    expect(drop).toEqual({ at: 5, cause: 'unexplained', code: 1006 });
    expect(describeDrop(drop)).toBe('unexplained drop');
  });
});
