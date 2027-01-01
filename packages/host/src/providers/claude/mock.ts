import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TRANSCRIPT_METADATA_KEY } from '../../compaction.js';
import { encodeFolder } from '../../history.js';
// Type-only import — erased at runtime, so it does NOT trigger the heavy lazy
// SDK load (the package is still imported dynamically in the real backend).

import {
  SdkBackend,
  SdkEnvelope,
  SdkRunOptions,
  VoiceTurnBackend,
  VoiceTurnEvent,
  VoiceTurnOptions,
} from '../../sdkBackend.js';
import { resultCostUsd } from './limits.js';
import type { LiveSettings, ProviderSession, SessionEvent, SessionMessage } from '../session.js';
import type { ClaudeOutput } from './ClaudeSession.js';

/** A controllable backend used by tests. Push events; iterate; close. */
export interface MockSdkBackend extends SdkBackend, VoiceTurnBackend {
  /** Configure the next run's event stream. Each `run()` consumes one queued script. */
  enqueue(events: SdkEnvelope[]): void;
  lastOptions(): SdkRunOptions | undefined;
  /** The next `voiceTurn()`'s events; a thrown error is an `Error` entry. */
  enqueueVoiceTurn(events: Array<VoiceTurnEvent | Error>): void;
  voiceTurns(): VoiceTurnOptions[];
}

export interface MockSdkBackendOptions {
  /**
   * Root that mirrors Claude Code's `~/.claude/projects` layout. When set, the
   * mock writes a real JSONL session file here per turn, as Claude Code does,
   * so a session can be found, resumed and forked like a real one. WHEN UNSET
   * (the unit-test default) the mock persists nothing and stays a pure
   * in-memory echo. The live host passes its configured root (see index.ts).
   */
  claudeProjectsRoot?: string;
  /**
   * How long (ms) the mock holds the `working` state per turn AFTER emitting
   * its content but BEFORE its result (a turn is over when the result lands).
   * This is an abortable wait: a `patch_stop`
   * on the chat aborts the controller and the run unwinds immediately. It gives
   * the live stack a genuine running-query window so stop-a-running-query is
   * exercisable (not just stop-an-idle-chat). The real SDK has such a window
   * inherently. Default 0 (unit tests stay fast/synchronous); the live host
   * sets it via `PATCH_MOCK_TURN_DELAY_MS`.
   */
  turnDelayMs?: number;
}

/**
 * How Claude Code persists a user turn that is a slash-command / skill
 * invocation: NOT the text it was handed, but a
 * <command-message>/<command-name>/<command-args> wrapper whose args are
 * everything after the command name, TRIMMED — the separator that followed the
 * name and any surrounding whitespace are discarded. Verified against a real
 * transcript (a prompt of `/ha-update\n\n<body> ` was persisted with args
 * carrying neither the leading newlines nor the trailing space).
 *
 * The mock reproduces that rewrite so its session file matches what Claude
 * Code would have written for the same prompt.
 *
 * A command NAME is required, not a bare leading slash, so an absolute path
 * (`/tmp/x`) stays a plain user turn exactly as real Claude Code leaves it.
 * The mock has no command registry, so any well-formed `/name` invocation is
 * treated as a real command.
 */
export function claudeCodePersistedUserTurn(prompt: string): string {
  const m = /^\/([A-Za-z0-9][\w:-]*)(?=\s|$)/.exec(prompt);
  if (m === null) return prompt;
  const name = m[1] as string;
  const args = prompt.slice(m[0].length).trim();
  const head = `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>`;
  return args.length > 0 ? `${head}\n<command-args>${args}</command-args>` : head;
}

/** Append one Claude-Code-shaped JSONL line (role + text) to the transcript. */
function appendTranscriptLine(
  path: string,
  role: 'user' | 'assistant',
  text: string,
  uuid?: string,
): string {
  return appendTranscriptEntry(
    path,
    { type: role, message: { role, content: [{ type: 'text', text }] } },
    uuid,
  );
}

/**
 * Append one raw Claude-Code JSONL entry (already in on-disk shape).
 *
 * Every entry carries a `uuid`, exactly as real Claude Code writes — that uuid
 * is the addressable fork point (`resumeSessionAt`) the branching feature
 * resolves a forked turn against (spec/04 § Branching). Without it the mock's
 * transcript would be un-forkable and the fork path un-exercisable off the real
 * SDK.
 */
function appendTranscriptEntry(
  path: string,
  entry: Record<string, unknown>,
  uuid: string = randomUUID(),
): string {
  appendFileSync(path, JSON.stringify({ uuid, ...entry }) + '\n', 'utf8');
  return uuid;
}

/**
 * Mock-side session fork: copy the parent transcript's shared prefix (every
 * entry up to and INCLUDING `throughNativeId`) into a fresh session file, so the
 * new track starts with the shared history and the parent file is untouched.
 * `throughNativeId: null` forks from an empty context. Mirrors what the real SDK's
 * `forkSession` + `resumeSessionAt` does on disk.
 */
function forkTranscript(
  projectsRoot: string,
  cwd: string,
  parentSessionId: string,
  newSessionId: string,
  throughNativeId: string | null,
): void {
  const dir = join(projectsRoot, encodeFolder(cwd));
  mkdirSync(dir, { recursive: true });
  const parentPath = join(dir, `${parentSessionId}.jsonl`);
  const newPath = join(dir, `${newSessionId}.jsonl`);
  if (throughNativeId === null || !existsSync(parentPath)) {
    writeFileSync(newPath, '', 'utf8');
    return;
  }
  const lines = readFileSync(parentPath, 'utf8')
    .split('\n')
    .filter((l) => l.length > 0);
  const prefix: string[] = [];
  for (const line of lines) {
    prefix.push(line);
    const parsed: unknown = JSON.parse(line);
    const uuid =
      typeof parsed === 'object' && parsed !== null
        ? (parsed as Record<string, unknown>)['uuid']
        : undefined;
    if (uuid === throughNativeId) break;
  }
  writeFileSync(newPath, prefix.length > 0 ? prefix.join('\n') + '\n' : '', 'utf8');
}

/**
 * Persist a single SDK envelope to the mock's session file in the SAME shape
 * Claude Code writes, and return the entry's uuid (the envelope's `nativeId`).
 *
 * Block shapes mirror real Claude Code JSONL:
 *   - assistant text   → assistant message, content `[{type:'text', text}]`
 *   - tool call        → assistant message, content `[{type:'tool_use', id, name, input}]`
 *   - tool result      → user message, content `[{type:'tool_result', tool_use_id, content}]`
 *   - permission       → assistant message, content `[{type:'tool_use', id, name, input}]`
 *                        (Claude Code records the proposed call; the surface
 *                        re-derives the approve/deny affordance on replay).
 */
function appendEnvelopeToTranscript(path: string, ev: SdkEnvelope): string | undefined {
  if ((ev.type === 'assistant' || ev.type === 'user') && ev.content) {
    return appendTranscriptLine(path, ev.type, ev.content);
  }
  if (ev.type === 'tool_use' && ev.tool) {
    return appendTranscriptEntry(path, {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'tool_use', id: ev.tool.callId, name: ev.tool.name, input: ev.tool.args },
        ],
      },
    });
  }
  if (ev.type === 'tool_result' && ev.toolResult) {
    return appendTranscriptEntry(path, {
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: ev.toolResult.callId,
            content: ev.toolResult.result,
            ...(ev.toolResult.isError ? { is_error: true } : {}),
          },
        ],
      },
    });
  }
  if (ev.type === 'permission' && ev.permission) {
    return appendTranscriptEntry(path, {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: ev.permission.requestId,
            name: ev.permission.tool,
            input: ev.permission.args,
            ...(ev.permission.description !== undefined
              ? { description: ev.permission.description }
              : {}),
          },
        ],
      },
    });
  }
  if (ev.type === 'system' && ev.compaction) {
    // Claude Code's own on-disk shape for a boundary (spec/02 § Context
    // compression): a top-level `system` entry, camelCase metadata, no message
    // block.
    return appendTranscriptEntry(path, {
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Conversation compacted',
      [TRANSCRIPT_METADATA_KEY]: {
        trigger: ev.compaction.trigger,
        preTokens: ev.compaction.preTokens,
        ...(ev.compaction.postTokens !== undefined ? { postTokens: ev.compaction.postTokens } : {}),
        ...(ev.compaction.durationMs !== undefined ? { durationMs: ev.compaction.durationMs } : {}),
      },
    });
  }
  // `result` / other `system` envelopes carry no chat-visible content — skip.
  return undefined;
}

/** Wait `ms`, resolving early (without throwing) if the abort signal fires. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Split text into small word-ish chunks so the mock streams several
 * `assistant_delta`s per turn (mirroring real token streaming). Whitespace is
 * kept with the preceding word so concatenating the chunks reproduces the
 * input exactly. Always returns at least one chunk for non-empty input.
 */
// This function's ONE call site (below, `chunkForStreaming(reply)`) always
// passes `reply`, the template literal `` `[mock] echo: ${runOpts.prompt}` ``
// — a non-empty, non-whitespace-only string regardless of `runOpts.prompt`
// (even an empty or all-whitespace prompt still leaves the literal
// "[mock] echo: " text). So both branches below are defensive-only and
// unreachable through the real call site; kept general-purpose/self-defending
// rather than exported solely to unit-test these edge cases directly.
function chunkForStreaming(text: string): string[] {
  /* v8 ignore next -- see the file comment above: `text` is never empty here */
  if (text.length === 0) return [];
  const chunks = text.match(/\S+\s*/g);
  /* v8 ignore next -- see the file comment above: `chunks` is never null/empty here */
  return chunks && chunks.length > 0 ? chunks : [text];
}

export function createMockSdkBackend(opts: MockSdkBackendOptions = {}): MockSdkBackend {
  const queue: SdkEnvelope[][] = [];
  const voiceQueue: Array<Array<VoiceTurnEvent | Error>> = [];
  const voiceSeen: VoiceTurnOptions[] = [];
  let last: SdkRunOptions | undefined;
  // Only persist a transcript when a root is explicitly configured. Unit tests
  // construct the mock with no options => no on-disk writes, pure echo.
  const projectsRoot = opts.claudeProjectsRoot;
  const turnDelayMs =
    opts.turnDelayMs ??
    (process.env['PATCH_MOCK_TURN_DELAY_MS'] !== undefined &&
    process.env['PATCH_MOCK_TURN_DELAY_MS'] !== ''
      ? Number(process.env['PATCH_MOCK_TURN_DELAY_MS'])
      : 0);

  const backend: MockSdkBackend = {
    // On `this`, so a test that overrides `run` on a copy of the mock gets sessions that run its own.
    openChatSession(sessionOpts) {
      return Promise.resolve(mockSession(this, sessionOpts));
    },
    enqueue(events) {
      queue.push(events);
    },
    lastOptions() {
      return last;
    },
    enqueueVoiceTurn(events) {
      voiceQueue.push(events);
    },
    voiceTurns() {
      return voiceSeen;
    },
    async *voiceTurn(turn) {
      voiceSeen.push(turn);
      const events = voiceQueue.shift();
      if (events === undefined) throw new Error('mock sdk backend: no voice turn queued');
      for (const e of events) {
        if (e instanceof Error) throw e;
        yield e;
      }
    },
    async *run(runOpts) {
      last = runOpts;
      // Stable session id across a resumed chat: reuse the resume id so the
      // transcript accumulates turns in ONE JSONL file (older events to page).
      const freshSessionId = (): string =>
        `mock-session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      // spec/04 § Branching — a FORK never continues the parent session: it
      // gets its own id, seeded with the shared prefix, so the parent track is
      // left exactly as it was and stays switchable-to.
      const isFork = runOpts.fork !== undefined;
      const sessionId =
        !isFork && runOpts.resumeSessionId && runOpts.resumeSessionId.length > 0
          ? runOpts.resumeSessionId
          : (runOpts.newSessionId ?? freshSessionId());
      if (isFork && projectsRoot !== undefined) {
        forkTranscript(
          projectsRoot,
          runOpts.cwd,
          runOpts.resumeSessionId ?? '',
          sessionId,
          runOpts.fork!.throughNativeId,
        );
      }

      // Dev/test trigger for the REAL blocking permission gate (unlike
      // `[[permission]]` below, which only emits the wire event without
      // blocking this generator — see its comment). This one actually calls
      // `runOpts.onPermissionRequest` and awaits it, mirroring how the real
      // SDK's `canUseTool` blocks the query iterator until the host resolves
      // the request, so the host's awaiting-permission -> resolve -> running
      // -> idle transition is exercisable end-to-end without the real SDK.
      // `onPermissionRequest` is wired for every mode now (chatRunner.ts), so
      // this mock mirrors the real SDK's OWN per-mode decision for an
      // ordinary tool call rather than just checking presence: `auto` and
      // `bypassPermissions` resolve an ordinary Bash call themselves, so the
      // call runs unblocked exactly as it would under those modes.
      const ordinaryCallBlocks =
        runOpts.permissionMode === 'default' ||
        runOpts.permissionMode === 'acceptEdits' ||
        runOpts.permissionMode === 'plan';
      if (runOpts.prompt.includes('[[bash-permission]]')) {
        const bashArgs = { command: 'echo hi' };
        const callId = `mock-bash-${Math.random().toString(36).slice(2, 8)}`;
        yield { type: 'assistant' as const, content: "I'd like to run a command." };
        if (runOpts.onPermissionRequest && ordinaryCallBlocks) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'Bash',
            args: bashArgs,
            description: 'Run: echo hi',
            callId: randomUUID(),
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'Bash',
                callId,
                // Carry the host's `denyMessage` where it has one, exactly as
                // the real adapter does (`toSdkPermissionResult`): an expiry is
                // not the user refusing, and a mock that flattens the two
                // cannot exercise the difference.
                result: decision.denyMessage ?? 'Permission denied by user',
                isError: true,
              },
            };
            yield { type: 'assistant' as const, content: "Okay, I won't run that." };
            yield { type: 'result' as const, sessionId };
            return;
          }
        }
        yield { type: 'tool_use' as const, tool: { name: 'Bash', args: bashArgs, callId } };
        yield {
          type: 'tool_result' as const,
          toolResult: { name: 'Bash', callId, result: 'hi\n' },
        };
        yield { type: 'assistant' as const, content: `[mock] echo: ${runOpts.prompt}` };
        yield { type: 'result' as const, sessionId };
        return;
      }

      // Dev/test trigger for the SDK's rare safety-check escalation (e.g. a
      // write to a "sensitive file") — unlike `[[bash-permission]]` above,
      // this one calls `onPermissionRequest` UNCONDITIONALLY, regardless of
      // `permissionMode`, because that's exactly what we proved live: the
      // real SDK can invoke its `canUseTool` gate for this class of request
      // even under `auto`/`bypassPermissions`, where an ordinary tool call
      // would never reach it.
      if (runOpts.prompt.includes('[[sensitive-file-permission]]')) {
        const editArgs = { file_path: '.claude/settings.json', content: '{}' };
        const callId = `mock-write-${Math.random().toString(36).slice(2, 8)}`;
        yield { type: 'assistant' as const, content: "I'd like to write a sensitive file." };
        if (runOpts.onPermissionRequest) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'Write',
            args: editArgs,
            description: 'Write: .claude/settings.json (sensitive file)',
            callId: randomUUID(),
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'Write',
                callId,
                result: 'Permission denied by user',
                isError: true,
              },
            };
            yield { type: 'assistant' as const, content: "Okay, I won't write that." };
            yield { type: 'result' as const, sessionId };
            return;
          }
        }
        yield { type: 'tool_use' as const, tool: { name: 'Write', args: editArgs, callId } };
        yield {
          type: 'tool_result' as const,
          toolResult: { name: 'Write', callId, result: 'ok' },
        };
        yield { type: 'assistant' as const, content: `[mock] echo: ${runOpts.prompt}` };
        yield { type: 'result' as const, sessionId };
        return;
      }

      // Dev/test trigger for the agent's built-in `AskUserQuestion` (spec/02
      // § Questions are not approvals). Like the sensitive-file trigger this
      // calls `onPermissionRequest` UNCONDITIONALLY — the real tool reaches
      // `canUseTool` under every permission mode, because there is nothing to
      // auto-approve: the permission layer IS the thing that collects the
      // answer. The tool then echoes back whatever `answers` it finds on its
      // (possibly updated) input, so this mock runs the returned `updatedInput`
      // rather than the args it proposed — which is exactly the mechanism the
      // host's answer substitution has to satisfy.
      if (runOpts.prompt.includes('[[ask-user-question]]')) {
        const askArgs: Record<string, unknown> = {
          questions: [
            {
              header: 'Library',
              question: 'Which date library should we use?',
              multiSelect: false,
              options: [
                { label: 'date-fns', description: 'Tree-shakeable, function per format.' },
                { label: 'Luxon', description: 'Rich zone handling, bigger bundle.' },
              ],
            },
          ],
        };
        const callId = `mock-ask-${Math.random().toString(36).slice(2, 8)}`;
        // `[[late-ask]]`: the agent works for a moment before it asks, so a message
        // typed meanwhile is queued BEFORE the question is raised.
        if (runOpts.prompt.includes('[[late-ask]]')) {
          await abortableDelay(150, runOpts.abortController.signal);
        }
        if (runOpts.onPermissionRequest) {
          const decision = await runOpts.onPermissionRequest({
            tool: 'AskUserQuestion',
            args: askArgs,
            description: 'Ask the user a question',
            callId: randomUUID(),
          });
          if (!decision.approve) {
            yield {
              type: 'tool_result' as const,
              toolResult: {
                name: 'AskUserQuestion',
                callId,
                result: decision.denyMessage ?? 'Permission denied by user',
                isError: true,
              },
            };
            yield { type: 'result' as const, sessionId };
            return;
          }
          const input = decision.updatedInput ?? askArgs;
          const answers = (input['answers'] ?? {}) as Record<string, string>;
          yield {
            type: 'tool_use' as const,
            tool: { name: 'AskUserQuestion', args: input, callId },
          };
          yield {
            type: 'tool_result' as const,
            toolResult: {
              name: 'AskUserQuestion',
              callId,
              result: `User has answered your questions: ${Object.entries(answers)
                .map(([q, a]) => `${q}: ${a}`)
                .join('; ')}`,
            },
          };
        }
        yield { type: 'result' as const, sessionId };
        return;
      }

      const reply = `[mock] echo: ${runOpts.prompt}`;
      // Deterministic dev triggers so the FULL wire-event stream (tool calls,
      // tool results, permission prompts) is reachable on the live mock stack —
      // not just plain assistant messages. A prompt that contains one of these
      // markers makes the mock emit the corresponding envelopes, exactly as the
      // real SDK would, so every surface's renderer (TUI, web, mobile) can be
      // verified against genuinely-streamed events. WHEN a test enqueues its own
      // script (queue non-empty) that wins; these triggers only shape the
      // DEFAULT script.
      const prompt = runOpts.prompt;
      const defaultScript: SdkEnvelope[] = [];
      if (prompt.includes('[[tool]]')) {
        const callId = `mock-call-${Math.random().toString(36).slice(2, 8)}`;
        defaultScript.push(
          { type: 'assistant' as const, content: "I'll read the file." },
          {
            type: 'tool_use' as const,
            tool: { name: 'Read', args: { file_path: 'src/layout.ts' }, callId },
          },
          {
            type: 'tool_result' as const,
            toolResult: { name: 'Read', callId, result: 'export const layout = {};' },
          },
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      } else if (prompt.includes('[[multi-edit]]')) {
        // G3-5 dev trigger: a SINGLE agent turn that edits MULTIPLE files, so
        // the web diff editor's change-set rail (spec/14 § Diff editor: "lists
        // every file in the same edit (one or many)") has a real multi-file
        // edit to list + navigate between. Each Edit is applied to disk so a
        // later save and diff has a real
        // target. The files are distinct so the rail shows >1 entry.
        const edits: Array<{ path: string; oldStr: string; newStr: string }> = [
          { path: 'note.txt', oldStr: 'hello world\n', newStr: 'hello patch\n' },
          { path: 'src/layout.ts', oldStr: 'const a = 1;\n', newStr: 'const a = 2;\n' },
          { path: 'README.md', oldStr: '# Project\n', newStr: '# Project (patched)\n' },
        ];
        defaultScript.push({ type: 'assistant' as const, content: "I'll edit several files." });
        for (const ed of edits) {
          const callId = `mock-edit-${Math.random().toString(36).slice(2, 8)}`;
          defaultScript.push(
            {
              type: 'tool_use' as const,
              tool: {
                name: 'Edit',
                args: { file_path: ed.path, old_string: ed.oldStr, new_string: ed.newStr },
                callId,
              },
            },
            {
              type: 'tool_result' as const,
              toolResult: { name: 'Edit', callId, result: 'ok' },
            },
          );
          try {
            const editTarget = join(runOpts.cwd, ed.path);
            mkdirSync(dirname(editTarget), { recursive: true });
            writeFileSync(editTarget, ed.newStr, 'utf8');
          } catch {
            // Best-effort dev convenience; the tool_call line still renders.
          }
        }
        defaultScript.push(
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      } else if (prompt.includes('[[edit]]')) {
        // G3 dev trigger: emit an APPLIED file-edit tool call (Edit) so the
        // web diff editor's "click a tool-call line → Monaco diff" path is
        // exercisable on the live mock stack. The mock also writes the file to
        // disk so a later save has a real on-disk target.
        const callId = `mock-edit-${Math.random().toString(36).slice(2, 8)}`;
        defaultScript.push(
          { type: 'assistant' as const, content: "I'll edit the file." },
          {
            type: 'tool_use' as const,
            tool: {
              name: 'Edit',
              args: {
                file_path: 'note.txt',
                old_string: 'hello world\n',
                new_string: 'hello patch\n',
              },
              callId,
            },
          },
          {
            type: 'tool_result' as const,
            toolResult: { name: 'Edit', callId, result: 'ok' },
          },
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
        try {
          const editTarget = join(runOpts.cwd, 'note.txt');
          mkdirSync(dirname(editTarget), { recursive: true });
          writeFileSync(editTarget, 'hello patch\n', 'utf8');
        } catch {
          // Best-effort dev convenience; the tool_call line still renders.
        }
      } else if (prompt.includes('[[permission]]')) {
        defaultScript.push(
          { type: 'assistant' as const, content: "I'd like to edit a file." },
          {
            type: 'permission' as const,
            permission: {
              requestId: `mock-perm-${Math.random().toString(36).slice(2, 8)}`,
              tool: 'Edit',
              args: {
                file_path: 'src/layout.ts',
                old_string: 'const a = 1;',
                new_string: 'const a = 2;',
              },
              description: 'Edit src/layout.ts',
            },
          },
          { type: 'result' as const, sessionId },
        );
      } else {
        // Stream the reply as token-ish deltas first (mirroring the real SDK
        // under includePartialMessages), THEN the durable assistant message —
        // so the mock dev stack exercises the SAME progressive-render path the
        // real backend drives. The deltas are live-only; only the final
        // assistant message is persisted to the transcript.
        for (const chunk of chunkForStreaming(reply)) {
          defaultScript.push({ type: 'assistant_delta' as const, content: chunk });
        }
        defaultScript.push(
          { type: 'assistant' as const, content: reply },
          { type: 'result' as const, sessionId },
        );
      }
      // The real SDK closes every turn with a `result`, and the host treats a
      // stream that ends without one as a dropped connection. A script that
      // ends without one is given the same closing frame.
      const queued = queue.shift();
      const script: SdkEnvelope[] =
        queued === undefined || queued.some((e) => e.type === 'result')
          ? (queued ?? defaultScript)
          : [
              ...queued,
              {
                type: 'result' as const,
                sessionId: [...queued].reverse().find((e) => e.sessionId)?.sessionId ?? sessionId,
              },
            ];

      // Persist this turn to the session file BEFORE streaming, as Claude Code
      // does. Only when a projects root is configured (live host); unit tests
      // skip.
      // Each entry's id rides on the envelope as `nativeId`, as the real SDK's
      // message uuid does.
      const entryIds = new Map<SdkEnvelope, string>();
      if (projectsRoot !== undefined) {
        const dir = join(projectsRoot, encodeFolder(runOpts.cwd));
        try {
          mkdirSync(dir, { recursive: true });
          const transcript = join(dir, `${sessionId}.jsonl`);
          appendTranscriptLine(
            transcript,
            'user',
            claudeCodePersistedUserTurn(runOpts.prompt),
            runOpts.promptId,
          );
          for (const ev of script) {
            const uuid = appendEnvelopeToTranscript(transcript, ev);
            if (uuid !== undefined && ev.nativeId === undefined) entryIds.set(ev, uuid);
          }
        } catch (err) {
          // NO FALLBACK silencing: a transcript write failure is surfaced so
          // the operator sees the live stack can't persist history.
          throw new Error(
            `mock backend: failed to persist transcript under ${dir}: ${(err as Error).message}`,
          );
        }
      }

      for (const ev of script) {
        if (runOpts.abortController.signal.aborted) return;
        // Yield asynchronously so consumers see real microtask boundaries.
        await Promise.resolve();
        // Hold the working window so stop-a-running-query is exercisable. It sits
        // before the result: a turn is over when its result lands (the stream
        // closing straight after, as Claude Code's does), so a hold after the
        // result would be cut short. The run stays `running` (-> `working`) for
        // the whole wait; a `patch_stop` abort resolves it immediately.
        if (ev.type === 'result') await abortableDelay(turnDelayMs, runOpts.abortController.signal);
        // A scripted result carrying the SDK's `total_cost_usd` reports it as the real loops do.
        const cost = resultCostUsd(ev.raw);
        if (cost !== undefined) runOpts.onResultCost?.(cost);
        // Stamp the (stable) sessionId onto the result so the host captures
        // it and resumes into the SAME transcript next turn.
        const nativeId = entryIds.get(ev);
        if (ev.type === 'result' && !ev.sessionId) {
          yield { ...ev, sessionId };
        } else {
          // Like the real SDK, an entry says which session it is in.
          yield nativeId !== undefined
            ? { ...ev, nativeId, sessionId: ev.sessionId ?? sessionId }
            : ev;
        }
      }
    },
  };
  return backend;
}

/** The message uuids each fake's sessions hold, by session id: what a resumed process reads in its transcript. */
const heldBySession = new WeakMap<object, Map<string, Set<string>>>();

function heldIn(backend: object, sessionId: string): Set<string> {
  const sessions = heldBySession.get(backend) ?? new Map<string, Set<string>>();
  heldBySession.set(backend, sessions);
  const held = sessions.get(sessionId) ?? new Set<string>();
  sessions.set(sessionId, held);
  return held;
}

/**
 * A chat session for a fake that can only answer one message at a time (`run`): the mock, and any double a
 * test supplies. Messages run in the order they arrive, each as its own `run` in the same session id; the
 * session is idle when none is left. The real backends have processes of their own.
 */
export function mockSession(
  backend: Pick<SdkBackend, 'run'>,
  opts: SdkRunOptions,
): ProviderSession {
  let handler: (event: SessionEvent) => unknown = () => undefined;
  const waiting: SessionMessage[] = [];
  let running: { abort: AbortController } | undefined;
  let working = false;
  let closed = false;
  let sessionId = opts.resumeSessionId;
  let firstMessage = true;
  const idleWaiters: (() => void)[] = [];
  let live: LiveSettings = {};
  const emit = (event: SessionEvent): unknown => handler(event);

  async function runOne(message: SessionMessage): Promise<void> {
    const abort = new AbortController();
    running = { abort };
    emit({ type: 'started', uuid: message.uuid });
    const forkedFrom = firstMessage ? opts.fork : undefined;
    firstMessage = false;
    const stopped = new Promise<'stopped'>((resolve) =>
      abort.signal.addEventListener('abort', () => resolve('stopped'), { once: true }),
    );
    const envelopes = backend
      .run({
        ...opts,
        ...(live.model !== undefined ? { model: live.model } : {}),
        ...(live.permissionMode !== undefined
          ? { permissionMode: live.permissionMode as SdkRunOptions['permissionMode'] }
          : {}),
        prompt: message.content,
        ...(message.images !== undefined ? { images: message.images } : {}),
        ...(sessionId !== undefined ? { resumeSessionId: sessionId } : {}),
        fork: forkedFrom,
        abortController: abort,
      })
      [Symbol.asyncIterator]();
    let seenResult = false;
    try {
      for (;;) {
        const pending = envelopes.next();
        pending.catch(() => undefined);
        // A stream can go on after its result (a background task reporting in) or never end (a lingering child).
        const next = await Promise.race([
          pending,
          stopped,
          ...(seenResult
            ? [new Promise<'stopped'>((resolve) => setTimeout(() => resolve('stopped'), 30))]
            : []),
        ]);
        if (next === 'stopped') break;
        if (next.done === true) break;
        const env = next.value;
        if (env.sessionId !== undefined && env.sessionId !== '') sessionId = env.sessionId;
        // What the chat does about one envelope (a stop, a failure) lands before the next is read.
        await emit({ type: 'output', output: { envelopes: [env] } satisfies ClaudeOutput });
        if (env.type === 'result') seenResult = true;
      }
      void Promise.resolve(envelopes.return?.()).catch(() => undefined);
      // A process that was closed says nothing more about what it was doing: its end is its `exited`.
      if (closed) return;
      // An interrupt is answered over a pipe: what follows it (the next message starting) comes after the asker has heard.
      if (abort.signal.aborted) await new Promise<void>((resolve) => setImmediate(resolve));
      emit({ type: abort.signal.aborted ? 'cancelled' : 'completed', uuid: message.uuid });
    } catch (error) {
      // As the real CLI: a turn that ends in error is said, then its message is reported cancelled, and the process
      // goes on; only the host closing it ends it. An interrupt ends the message without the provider failing.
      if (!abort.signal.aborted)
        emit({
          type: 'failed',
          failure: { error: error instanceof Error ? error : new Error(String(error)) },
        });
      emit({ type: 'cancelled', uuid: message.uuid });
    } finally {
      running = undefined;
      if (sessionId !== undefined) heldIn(backend, sessionId).add(message.uuid);
    }
  }

  async function drain(): Promise<void> {
    if (working) return;
    working = true;
    emit({ type: 'busy' });
    try {
      // A real process answers over a pipe, never within the write that asked.
      await new Promise<void>((resolve) => setImmediate(resolve));
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        if (closed) break;
        await runOne(next);
      }
      working = false;
      for (const w of idleWaiters.splice(0)) w();
      if (!closed) emit({ type: 'idle' });
    } catch (error) {
      emit({
        type: 'failed',
        failure: {
          error: error instanceof Error ? error : new Error(String(error)),
        },
      });
      closed = true;
    } finally {
      working = false;
      for (const w of idleWaiters.splice(0)) w();
      if (closed) emit({ type: 'exited', code: null, signal: null });
    }
  }

  return {
    takes: { steer: true, afterTurn: true },
    given: new Set(),
    onEvent(next) {
      handler = next;
    },
    send(message) {
      // As the real CLI: a message its session holds is reported completed and never run, with no idle after it.
      if (sessionId !== undefined && heldIn(backend, sessionId).has(message.uuid)) {
        setImmediate(() => emit({ type: 'completed', uuid: message.uuid }));
        return;
      }
      if (message.mode === 'now') {
        waiting.unshift(message);
        running?.abort.abort();
      } else waiting.push(message);
      void drain();
    },
    cancel(uuid) {
      const at = waiting.findIndex((m) => m.uuid === uuid);
      if (at === -1) return Promise.resolve(false);
      waiting.splice(at, 1);
      return Promise.resolve(true);
    },
    interrupt() {
      // What the agent was already saying (the refusal that ended its question) is heard before the interrupt is.
      const ending = running;
      return new Promise<void>((resolve) =>
        setImmediate(() => {
          ending?.abort.abort();
          resolve();
        }),
      );
    },
    async stop() {
      if (!working) return;
      const idle = new Promise<void>((resolve) => idleWaiters.push(resolve));
      waiting.length = 0;
      running?.abort.abort();
      await idle;
    },
    settings(changed: LiveSettings) {
      live = { ...live, ...changed };
      return Promise.resolve();
    },
    outputBytes: () => 0,
    markSettled: () => undefined,
    close() {
      closed = true;
      waiting.length = 0;
      running?.abort.abort();
      if (!working) emit({ type: 'exited', code: null, signal: null });
    },
  };
}
