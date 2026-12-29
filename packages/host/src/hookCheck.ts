// Message hooks — the host half (spec/20-hooks.md).
//
// A hook's `hook.check_request` arrives with either a `script` (run on this
// host, message+context JSON on stdin) or a `prompt` (a one-shot, tool-less
// model query on this host's own backend — no separate paid API, the same
// credential gate a real chat turn uses). Either way the host answers
// `hook.check_result`, never silently.

import { prompts, type PromptStore } from './promptStore.js';
import { tailCodePoints } from '@patch/wire';
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import type { Logger } from 'pino';
import type { HookCheckRequestEvent, WireEvent } from '@patch/wire';
import { HookCheckOutcome } from '@patch/wire/hooks';
import { expandHome } from './expandHome.js';
import { personsEnv } from './launchEnv.js';
import type { SdkBackend } from './sdkBackend.js';
import { oneShotText } from './oneShotText.js';
import type { OAuthCheckResult } from './hostOptions.js';
import { plural } from '@patch/wire';

/** Keep stdout/stderr from growing unbounded in the reply. */
const OUTPUT_TAIL_LIMIT = 4000;
function tail(s: string): string {
  const t = s.trimEnd();
  return t.length <= OUTPUT_TAIL_LIMIT ? t : `…${tailCodePoints(t, OUTPUT_TAIL_LIMIT)}`;
}

/**
 * Parse a hook's stdout/model reply per spec/20-hooks.md § Outcome: empty →
 * pass; otherwise must parse as `HookCheckOutcome` JSON, allowing it to be
 * wrapped in a ```json fenced block (the common way a model replies).
 */
export function parseHookOutcome(raw: string): HookCheckOutcome | null {
  const trimmed = raw.trim();
  if (trimmed === '') return { decision: 'pass' };
  const unfenced = trimmed.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```$/, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(unfenced);
  } catch {
    return null;
  }
  const result = HookCheckOutcome.safeParse(parsed);
  return result.success ? result.data : null;
}

export interface HandleHookCheckDeps {
  sdkBackend: SdkBackend;
  resolveOAuth: (model?: string) => OAuthCheckResult | Promise<OAuthCheckResult>;
  logger: Logger;
}

export async function handleHookCheck(
  event: HookCheckRequestEvent,
  sender: (e: WireEvent) => void,
  deps: HandleHookCheckDeps,
): Promise<void> {
  const started = Date.now();
  const reply = (r: {
    status: 'ok' | 'failed' | 'timeout';
    outcome?: HookCheckOutcome;
    error?: string;
  }): void => {
    sender({
      type: 'hook.check_result',
      requestId: event.requestId,
      hookId: event.hookId,
      status: r.status,
      ...(r.outcome !== undefined ? r.outcome : {}),
      ...(r.error !== undefined ? { error: r.error } : {}),
      durationMs: Date.now() - started,
    });
  };

  if (event.kind === 'script') {
    runScriptHook(event, reply, deps.logger);
    return;
  }
  await runPromptHook(event, reply, deps);
}

function runScriptHook(
  event: HookCheckRequestEvent,
  reply: (r: {
    status: 'ok' | 'failed' | 'timeout';
    outcome?: HookCheckOutcome;
    error?: string;
  }) => void,
  logger: Logger,
): void {
  const script = event.script;
  if (!script) {
    reply({ status: 'failed', error: 'script hook carried no command' });
    return;
  }
  const folder = expandHome(event.context.folder);
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    reply({ status: 'failed', error: `folder not found on this host: ${event.context.folder}` });
    return;
  }
  const stdin = JSON.stringify({
    message: event.context.message,
    chatId: event.context.chatId,
    folder: event.context.folder,
    hostId: event.context.hostId,
    specialThread: event.context.specialThread,
    // Present only on an agent_response check (spec/20 § script).
    ...(event.context.toolCallsSummary !== undefined
      ? { toolCallsSummary: event.context.toolCallsSummary }
      : {}),
  });
  // Same login-then-plain-shell shape as a job's `script` action
  // (`jobExec.ts`) — see that file for why `exec` matters here.
  const child = execFile(
    '/bin/bash',
    ['-lc', 'exec /bin/bash -c "$PATCH_HOOK_COMMAND"'],
    {
      cwd: folder,
      env: { ...personsEnv(), PATCH_HOOK_COMMAND: script.command },
      timeout: event.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      killSignal: 'SIGKILL',
    },
    (err, stdout, stderr) => {
      if (err !== null) {
        const killed = (err as NodeJS.ErrnoException & { killed?: boolean }).killed === true;
        logger.warn(
          { hookId: event.hookId, err: err.message, killed },
          'hook.check_request: script failed',
        );
        reply({
          status: killed ? 'timeout' : 'failed',
          error: killed
            ? `command killed after its ${event.timeoutMs}ms timeout`
            : `command exited non-zero: ${tail(stderr) || err.message}`,
        });
        return;
      }
      const outcome = parseHookOutcome(stdout);
      if (outcome === null) {
        reply({
          status: 'failed',
          error: `stdout was not the documented JSON shape: ${tail(stdout)}`,
        });
        return;
      }
      reply({ status: 'ok', outcome });
    },
  );
  // A script that exits without reading its stdin breaks the pipe (EPIPE). That
  // is the script's choice, not a failure of ours: its exit status decides.
  child.stdin?.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code !== 'EPIPE') {
      logger.warn({ hookId: event.hookId, err: err.message }, 'hook.check_request: stdin write');
    }
  });
  child.stdin?.write(stdin);
  child.stdin?.end();
  child.unref();
}

export function buildPromptHookQuery(
  event: HookCheckRequestEvent,
  store: PromptStore = prompts,
): string {
  const prompt = event.prompt;
  const images = event.context.images?.length ?? 0;
  return [
    prompt?.instructions ?? '',
    '',
    store.render('oneshot.hook-check.message', { message: event.context.message }),
    ...(event.context.toolCallsSummary !== undefined
      ? ['', store.render('oneshot.hook-check.tools', { summary: event.context.toolCallsSummary })]
      : []),
    ...(images > 0
      ? [
          '',
          store.render('oneshot.hook-check.images', {
            attached: `${images} attached ${plural(images, 'image')}`,
          }),
        ]
      : []),
    '',
    store.text('oneshot.hook-check.reply'),
  ].join('\n');
}

async function runPromptHook(
  event: HookCheckRequestEvent,
  reply: (r: {
    status: 'ok' | 'failed' | 'timeout';
    outcome?: HookCheckOutcome;
    error?: string;
  }) => void,
  deps: HandleHookCheckDeps,
): Promise<void> {
  const prompt = event.prompt;
  if (!prompt) {
    reply({ status: 'failed', error: 'prompt hook carried no instructions' });
    return;
  }
  const auth = await deps.resolveOAuth(prompt.model);
  if (!auth.ok) {
    reply({ status: 'failed', error: `no credential available: ${auth.reason}` });
    return;
  }
  const abortController = new AbortController();
  try {
    const raw = await oneShotText({
      sdkBackend: deps.sdkBackend,
      prompt: buildPromptHookQuery(event),
      images: event.context.images,
      cwd: expandHome(event.context.folder),
      model: prompt.model,
      accessToken: auth.accessToken,
      bedrock: auth.bedrock,
      accountId: auth.accountId,
      timeoutMs: event.timeoutMs,
      errorFallback: 'hook prompt check: SDK error envelope',
      abortController,
    });
    const outcome = parseHookOutcome(raw);
    if (outcome === null) {
      reply({
        status: 'failed',
        error: `model reply was not the documented JSON shape: ${tail(raw)}`,
      });
      return;
    }
    reply({ status: 'ok', outcome });
  } catch (err) {
    if (abortController.signal.aborted) {
      reply({ status: 'timeout', error: `no answer within ${event.timeoutMs}ms` });
      return;
    }
    deps.logger.warn(
      { hookId: event.hookId, err: (err as Error).message },
      'hook prompt check failed',
    );
    reply({ status: 'failed', error: (err as Error).message });
  }
}
