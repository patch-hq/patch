import { describe, it, expect } from 'vitest';
import { translateSdkMessage } from '../src/providers/claude/translate.js';

const REJECTED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
const STOPPED = `${REJECTED} Correction to the text above: this call was stopped while running, not refused before it ran. It may have run in part or in full, and its changes may have been written. No permission prompt was involved. The instruction to stop and wait still stands.`;

const resultOf = (content: unknown, isError = true) =>
  translateSdkMessage({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content, is_error: isError }],
    },
  })[0]?.toolResult;

describe('a call stopped while running', () => {
  it.each([
    ['a string', STOPPED],
    ['text blocks', [{ type: 'text', text: STOPPED }]],
  ])('says so in place of the note written for the model, as %s', (_, content) => {
    expect(resultOf(content)).toMatchObject({
      result: 'Stopped while running. It may have partly finished.',
      isError: true,
    });
  });

  it('is not claimed for a call refused before it ran', () => {
    expect(resultOf(REJECTED)?.result).toBe(REJECTED);
  });

  it('is not claimed for output that quotes the note', () => {
    const output = `12: ${STOPPED}`;
    const result = resultOf(output, false);
    expect(result?.result).toBe(output);
    expect(result?.isError).toBeUndefined();
  });
});
