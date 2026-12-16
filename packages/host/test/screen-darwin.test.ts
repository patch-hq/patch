import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { createDarwinScreenDriver } from '../src/screen/darwin.js';

describe('darwin screen driver asking for a permission', () => {
  it('opens the settings pane as well as asking for the prompt, which macOS 27 may drop', async () => {
    const calls: string[] = [];
    const driver = createDarwinScreenDriver({
      logger: pino({ level: 'silent' }),
      helper: {
        call: async (cmd: string, args?: Record<string, unknown>) =>
          void calls.push(`${cmd} ${String(args?.permission)}`),
        close() {},
      } as never,
      open: async (args) => void calls.push(`open ${args.join(' ')}`),
    });
    await driver.requestPermission('accessibility');
    expect(calls).toEqual([
      'request accessibility',
      'open x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    ]);
  });
});
