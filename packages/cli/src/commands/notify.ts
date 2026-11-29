// `patch notify *` — tools for testing how Patch reaches the user.
//
// speak-test → REST: POST /api/speak-test. Sends one spoken alert to exactly
//              one surface, so an alert that never sounds can be chased
//              without waiting for an agent to make one.

import { Command } from 'commander';
import type { CommonOpts } from './_common.js';
import { emitJson, emitText, getTransport, run } from './_common.js';
import { resolveChatId } from './chatId.js';

interface SpeakTestOpts extends CommonOpts {
  surface?: string;
  kind?: string;
  chat?: string;
}

/** The request body for `speak-test`; exactly one of surface or kind. */
export function speakTestBody(
  text: string,
  opts: { surface?: string; kind?: string },
): { text: string; surfaceId?: string; kind?: 'desktop' | 'mobile' } {
  if ((opts.surface === undefined) === (opts.kind === undefined)) {
    throw new Error('give exactly one of --surface <id> or --kind desktop|mobile');
  }
  if (opts.kind !== undefined && opts.kind !== 'desktop' && opts.kind !== 'mobile') {
    throw new Error('--kind must be desktop or mobile');
  }
  return {
    text,
    ...(opts.surface !== undefined ? { surfaceId: opts.surface } : {}),
    ...(opts.kind !== undefined ? { kind: opts.kind } : {}),
  };
}

export function registerNotifyCommands(program: Command): void {
  const notify = program.command('notify').description('Test how Patch reaches you');

  notify
    .command('speak-test <text>')
    .description('Speak <text> aloud on one surface (a spoken alert, as under Auto-notify)')
    .option('--surface <id>', 'the surface id (see `patch surfaces list`)')
    .option('--kind <kind>', 'desktop or mobile: the most recently heard one')
    .option('--chat <id>', 'the chat whose host speaks it (default: the Manager)')
    .option('--json', 'JSON output')
    .action(async (text: string, opts: SpeakTestOpts) => {
      await run(opts, async () => {
        const body = speakTestBody(text, opts);
        const t = getTransport({ ...opts, remote: true });
        const chatId = opts.chat !== undefined ? await resolveChatId(t, opts.chat) : undefined;
        const res = await t.post<{ ok: true; surfaceId: string; surfaceKind: string }>(
          '/api/speak-test',
          { ...body, ...(chatId !== undefined ? { chatId } : {}) },
        );
        if (opts.json) emitJson(res);
        else emitText(`sent to ${res.surfaceKind} ${res.surfaceId}`);
      });
    });
}
