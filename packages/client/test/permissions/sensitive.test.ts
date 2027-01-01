import { describe, expect, it, vi } from 'vitest';
import { chooseOption } from '../../src/index.js';

describe('chooseOption', () => {
  const always = {
    value: 'always',
    label: 'Always allow',
    confirm: { title: 'T', message: 'M', action: 'A' },
  };

  it('saves an ordinary option without asking', async () => {
    const ask = vi.fn();
    const save = vi.fn();
    await chooseOption({ value: 'off', label: 'Off' }, 'ask', ask, save);
    expect(ask).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith('off');
  });

  it('saves one with a warning only on a yes', async () => {
    const save = vi.fn();
    await chooseOption(always, 'ask', async () => false, save);
    expect(save).not.toHaveBeenCalled();
    await chooseOption(always, 'ask', async () => true, save);
    expect(save).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledWith('always');
  });

  it('does not warn again about the option already on', async () => {
    const ask = vi.fn();
    await chooseOption(always, 'always', ask, vi.fn());
    expect(ask).not.toHaveBeenCalled();
  });
});
