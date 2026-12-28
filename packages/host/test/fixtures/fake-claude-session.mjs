#!/usr/bin/env node
// A stand-in for a long-lived `claude` in stream-json mode, speaking what the
// session code reads: it answers control requests, works through user
// messages one at a time (a `priority: now` message first, `later` last) and
// reports `command_lifecycle` and `session_state_changed` as the real CLI does
// with CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS set. It stays up until stdin closes.
//
// With a file `merge` in the cwd, a message arriving mid-turn joins the turn at once, the way the
// real CLI folds it in at the next tool boundary: it starts then, and finishes with the turn's one result.
//
// Each message takes until the file `release-<first word of its text>` appears
// in the cwd, so a test decides exactly when a message finishes. Every user line
// received is appended to `received.jsonl`, and each process's arguments to `argv.jsonl`.
// It reports the session id it was started on (`--session-id`, else the one it resumes).
//
// Each turn opens with an `init` naming the permission mode in force, as the real CLI's does. With a
// file `no-auto` in the cwd, `auto` is unavailable and it runs `default` instead without saying so.
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
let permissionMode = flag('--permission-mode');
const SESSION = flag('--session-id') ?? flag('--resume') ?? 'sess';
appendFileSync('argv.jsonl', `${JSON.stringify(process.argv.slice(2))}\n`);

// With a file `deaf` in the cwd it ignores interrupts and SIGTERM, so only SIGKILL ends it.
process.on('SIGTERM', () => {
  if (!existsSync('deaf')) process.exit(0);
});

const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const queue = [];
let working = false;
let current;
let merged = [];
let timer;
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const text = (m) =>
  typeof m.message.content === 'string'
    ? m.message.content
    : (m.message.content.find((b) => b.type === 'text')?.text ?? '');

function next() {
  if (working) return;
  queue.sort((a, b) => rank(a) - rank(b));
  const m = queue.shift();
  if (!m) return;
  working = true;
  current = m;
  say({
    type: 'system',
    subtype: 'session_state_changed',
    state: 'running',
    uuid: id(),
    session_id: SESSION,
  });
  say({
    type: 'command_lifecycle',
    command_uuid: m.uuid,
    state: 'started',
    uuid: id(),
    session_id: SESSION,
  });
  say({
    type: 'system',
    subtype: 'init',
    permissionMode: permissionMode === 'auto' && existsSync('no-auto') ? 'default' : permissionMode,
    uuid: id(),
    session_id: SESSION,
  });
  const word = text(m).split(' ')[0];
  // With a file `credits-error` in the cwd the model is refused for want of credit, as Claude Code words it:
  // a rejected rate-limit event, the error result, and the message cancelled.
  if (existsSync('credits-error')) {
    say({
      type: 'rate_limit_event',
      rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1798761600 },
      session_id: SESSION,
      uuid: id(),
    });
    say({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: 'Fable 5.2 requires usage credits. Switch to another model to continue.',
      session_id: SESSION,
      total_cost_usd: 0,
      usage: {},
    });
    say({
      type: 'command_lifecycle',
      command_uuid: m.uuid,
      state: 'cancelled',
      uuid: id(),
      session_id: SESSION,
    });
    working = false;
    // As the real CLI does, it reports itself idle once the message is over.
    say({
      type: 'system',
      subtype: 'session_state_changed',
      state: 'idle',
      uuid: id(),
      session_id: SESSION,
    });
    return;
  }
  timer = setInterval(() => {
    if (!existsSync(`release-${word}`)) return;
    clearInterval(timer);
    say({
      type: 'assistant',
      session_id: SESSION,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `done ${word}` }],
        stop_reason: 'end_turn',
      },
    });
    say({
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: SESSION,
      result: `done ${word}`,
      total_cost_usd: 0,
      usage: {},
    });
    for (const done of [m, ...merged]) {
      say({
        type: 'command_lifecycle',
        command_uuid: done.uuid,
        state: 'completed',
        uuid: id(),
        session_id: SESSION,
      });
    }
    merged = [];
    working = false;
    // A protocol-2 runner closes claude's stdin at the result; a file here makes this one go the same way.
    if (existsSync('exit-after-result')) process.exit(0);
    if (queue.length > 0) next();
    else
      say({
        type: 'system',
        subtype: 'session_state_changed',
        state: 'idle',
        uuid: id(),
        session_id: SESSION,
      });
  }, 20);
}
const rank = (m) => (m.priority === 'now' ? 0 : m.priority === 'later' ? 2 : 1);

createInterface({ input: process.stdin })
  .on('line', (line) => {
    const m = JSON.parse(line);
    if (m.type === 'control_request') {
      const sub = m.request.subtype;
      if (sub === 'interrupt' && existsSync('deaf')) {
        // A claude wedged in a tool: it never answers an interrupt.
      } else if (sub === 'interrupt') {
        // The running turn ends in an error result, as the real CLI's does, and its message is cancelled.
        if (working) {
          clearInterval(timer);
          say({
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            errors: ['interrupted'],
            session_id: SESSION,
            usage: {},
          });
          say({
            type: 'command_lifecycle',
            command_uuid: current.uuid,
            state: 'cancelled',
            uuid: id(),
            session_id: SESSION,
          });
          working = false;
          if (queue.length > 0) next();
          else
            say({
              type: 'system',
              subtype: 'session_state_changed',
              state: 'idle',
              uuid: id(),
              session_id: SESSION,
            });
        }
        say({
          type: 'control_response',
          response: { subtype: 'success', request_id: m.request_id, response: {} },
        });
      } else if (sub === 'cancel_async_message') {
        const i = queue.findIndex((q) => q.uuid === m.request.message_uuid);
        if (i >= 0) {
          const [q] = queue.splice(i, 1);
          say({
            type: 'command_lifecycle',
            command_uuid: q.uuid,
            state: 'cancelled',
            uuid: id(),
            session_id: SESSION,
          });
        }
        say({
          type: 'control_response',
          response: {
            subtype: 'success',
            request_id: m.request_id,
            response: { cancelled: i >= 0 },
          },
        });
      } else {
        if (sub === 'set_permission_mode') permissionMode = m.request.mode;
        // A session given MCP servers is asked how they are doing: the real CLI always sends a list.
        const response = sub === 'mcp_status' ? { mcpServers: [] } : {};
        say({
          type: 'control_response',
          response: { subtype: 'success', request_id: m.request_id, response },
        });
      }
    } else if (m.type === 'user') {
      appendFileSync('received.jsonl', `${line}\n`);
      say({
        type: 'command_lifecycle',
        command_uuid: m.uuid,
        state: 'queued',
        uuid: id(),
        session_id: SESSION,
      });
      if (working && m.priority !== 'now' && m.priority !== 'later' && existsSync('merge')) {
        merged.push(m);
        say({
          type: 'command_lifecycle',
          command_uuid: m.uuid,
          state: 'started',
          uuid: id(),
          session_id: SESSION,
        });
      } else {
        queue.push(m);
        next();
      }
    }
  })
  .on('close', () => process.exit(0));
