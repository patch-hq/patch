import { describe, expect, it, vi } from 'vitest';
import { Startup } from '../src/chat/startup.js';
import { StartRefused } from '../src/chat/sessionProcess.js';

function make() {
  const fail = vi.fn();
  const error = vi.fn();
  const host = { refusals: { fail }, logger: { error } } as never;
  return { startup: new Startup(host), fail, error };
}

describe('a start a gate refused is not restated as a server error', () => {
  it('stays silent: the gate already said why in the chat', async () => {
    const { startup, fail } = make();
    startup.refuseVisibly('c1', Promise.reject(new StartRefused()));
    await new Promise((r) => setTimeout(r, 0));
    expect(fail).not.toHaveBeenCalled();
  });

  it('still says any other failure to restart', async () => {
    const { startup, fail } = make();
    startup.refuseVisibly('c1', Promise.reject(new Error('boom')));
    await new Promise((r) => setTimeout(r, 0));
    expect(fail).toHaveBeenCalledWith('c1', 'sdk_error', 'The turn could not be restarted: boom');
  });
});
