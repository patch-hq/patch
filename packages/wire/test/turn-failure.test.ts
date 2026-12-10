import { describe, expect, it } from 'vitest';
import { turnFailureView } from '../src/index.js';

describe('turnFailureView', () => {
  it('says plainly that a turn stopped, with nothing under Details', () => {
    expect(turnFailureView({ code: 'turn_stopped', message: '' }, 'Claude')).toEqual({
      headline: 'Claude stopped mid-reply',
      note: 'The reply above may be incomplete.',
    });
  });

  it('puts what the provider stated under Details, verbatim', () => {
    const provider = { name: 'claude', status: 529, type: 'overloaded_error', text: 'Overloaded' };
    expect(turnFailureView({ code: 'sdk_error', message: '', provider }, 'Claude')).toEqual({
      headline: 'Claude returned an error',
      details: '529 · overloaded_error\nOverloaded',
    });
  });

  it('shows an older host’s message as it came', () => {
    expect(turnFailureView({ code: 'sdk_error', message: 'boom' }, 'Claude')).toEqual({
      headline: 'The turn failed',
      details: 'boom',
    });
  });
});
