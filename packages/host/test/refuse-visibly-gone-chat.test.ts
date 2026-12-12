import { describe, expect, it, vi } from 'vitest';
import { Startup, type StartupHost } from '../src/chat/startup.js';
import { ChatNotFoundError } from '../src/chat/errors.js';

function startupWith() {
  const fail = vi.fn();
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
  const host = { logger, refusals: { fail } } as unknown as StartupHost;
  return { startup: new Startup(host), fail };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('refuseVisibly', () => {
  it('says nothing in a chat that is no longer on this host', async () => {
    const { startup, fail } = startupWith();
    startup.refuseVisibly('c1', Promise.reject(new ChatNotFoundError('c1')));
    await settle();
    expect(fail).not.toHaveBeenCalled();
  });

  it('still says a real failure in the chat', async () => {
    const { startup, fail } = startupWith();
    startup.refuseVisibly('c1', Promise.reject(new Error('boom')));
    await settle();
    expect(fail).toHaveBeenCalledWith('c1', 'sdk_error', 'The turn could not be restarted: boom');
  });
});
