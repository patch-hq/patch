#!/usr/bin/env node
// A scripted stand-in for the `claude` CLI, for the real-stack tests. Speaks the
// stream-json the Agent SDK drives. Deterministic, and every prompt it is given
// is written down so a test can read what the PROVIDER actually received.
//
// Control directory: $PATCH_FAKE_DIR
//   received.jsonl   one line per prompt received: {pid, ppid, resume, oneShot, text, at}
//   fault-error      a number N: the next N prompts end with a transient API error
//                    (overloaded, 529) instead of a reply; the file counts down.
//   fault-limit      while this file exists every prompt ends with a usage-limit
//                    error naming a reset time; delete it to release the limit.
//   fault-session-gone  while this file exists, starting with --resume fails the
//                    way the CLI does for a session it no longer has.
//   release-<name>   a prompt containing `[hold:<name>]` is held (turn open, one
//                    assistant line sent) until this file exists.
//   fault-die-before-ack  a number N: the next N prompts end the process before it
//                    says it has the message, as a crash on start-up would.
//   a prompt containing `[cut-mid]` sends one assistant line and then exits 0 with no
//                    result (a stream cut).
// A prompt containing `[die]` ends the process with no result, as a crash would.
// Otherwise the reply is `reply: <prompt text>`.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

if (process.argv.includes('--version')) {
  process.stdout.write('2.1.0 (Claude Code)\n');
  process.exit(0);
}
const dir = process.env.PATCH_FAKE_DIR;
if (!dir) {
  process.stderr.write('fake-claude: PATCH_FAKE_DIR is not set\n');
  process.exit(2);
}
mkdirSync(dir, { recursive: true });
const argv = process.argv.slice(2);
const at = (flag) => {
  const i = argv.indexOf(flag);
  return i === -1 ? undefined : argv[i + 1];
};
const resume = at('--resume');
if (resume && existsSync(join(dir, 'fault-session-gone'))) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
const oneShot = argv.includes('--no-session-persistence');
const permissionMode = at('--permission-mode') ?? 'default';
const sessionId = resume ?? at('--session-id') ?? `fake-session-${process.pid}`;
const say = (o) => process.stdout.write(`${JSON.stringify({ session_id: sessionId, ...o })}\n`);
const textOf = (content) =>
  typeof content === 'string'
    ? content
    : (content ?? []).map((b) => (b.type === 'text' ? b.text : '')).join('');

// Like the real CLI, keep the session as a transcript file under the config dir:
// the host checks it exists before it resumes (a chat whose session is gone is told so).
const configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const transcriptDir = join(configDir, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
mkdirSync(transcriptDir, { recursive: true });
const transcript = join(transcriptDir, `${sessionId}.jsonl`);
const keep = (o) => appendFileSync(transcript, `${JSON.stringify({ sessionId, ...o })}\n`);

let n = 0;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.type === 'control_request') {
    const sub = m.request?.subtype;
    const response =
      sub === 'initialize'
        ? {
            commands: [],
            output_style: 'default',
            available_output_styles: ['default'],
            models: [],
            account: {},
          }
        : sub === 'mcp_status'
          ? { mcpServers: [] }
          : {};
    say({
      type: 'control_response',
      response: { subtype: 'success', request_id: m.request_id, response },
    });
    return;
  }
  if (m.type !== 'user') return;
  const text = textOf(m.message?.content);
  appendFileSync(
    join(dir, 'received.jsonl'),
    `${JSON.stringify({ pid: process.pid, ppid: process.ppid, resume, oneShot, text, at: Date.now() })}\n`,
  );
  const early = join(dir, 'fault-die-before-ack');
  if (existsSync(early)) {
    const left = Number(readFileSync(early, 'utf8').trim());
    if (left > 0) {
      writeFileSync(early, String(left - 1));
      process.exit(1);
    }
  }
  // Like the real CLI, say the message is in before doing anything with it.
  say({ type: 'command_lifecycle', command_uuid: m.uuid, state: 'queued', uuid: randomUUID() });
  keep({ type: 'user', message: m.message });
  queue.push({ uuid: m.uuid, text });
  next();
});

// Like the real CLI with CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS set: one message at a
// time, each `started` then `completed` (or `cancelled` on an error result), and the
// session `running` while it works and `idle` once the queue is empty.
const queue = [];
let working = false;
const lifecycle = (uuid, state) =>
  say({ type: 'command_lifecycle', command_uuid: uuid, state, uuid: randomUUID() });
const sessionState = (state) =>
  say({ type: 'system', subtype: 'session_state_changed', state, uuid: randomUUID() });

function next() {
  if (working) return;
  const m = queue.shift();
  if (!m) return;
  working = true;
  sessionState('running');
  lifecycle(m.uuid, 'started');
  const end = (state) => {
    lifecycle(m.uuid, state);
    working = false;
    if (queue.length > 0) next();
    else sessionState('idle');
  };
  runTurn(
    m.text,
    () => end('completed'),
    () => end('cancelled'),
  );
}

function runTurn(text, completed, cancelled) {
  const turn = ++n;
  if (turn === 1) {
    say({
      type: 'system',
      subtype: 'init',
      cwd: process.cwd(),
      tools: [],
      model: 'fake',
      permissionMode,
      apiKeySource: 'none',
      mcp_servers: [],
      slash_commands: [],
    });
  }
  if (text.includes('[die]')) process.exit(1);
  const failed = (message) => {
    say({
      type: 'result',
      subtype: 'success',
      is_error: true,
      result: message,
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    cancelled();
  };
  if (existsSync(join(dir, 'fault-limit'))) {
    // Claude Code states a limit as its own `rate_limit_event` before the failing
    // result; the file's content is how many seconds ahead the window resets.
    const secs = Number(readFileSync(join(dir, 'fault-limit'), 'utf8').trim() || '30');
    say({
      type: 'rate_limit_event',
      rate_limit_info: {
        status: 'rejected',
        rateLimitType: 'five_hour',
        resetsAt: Math.floor(Date.now() / 1000) + secs,
      },
    });
    return failed("You've hit your limit \u00b7 resets 11pm (UTC)");
  }
  const errFile = join(dir, 'fault-error');
  if (existsSync(errFile)) {
    const left = Number(readFileSync(errFile, 'utf8').trim());
    if (left > 0) {
      writeFileSync(errFile, String(left - 1));
      return failed(
        'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      );
    }
  }
  const assistant = (t) =>
    say({
      type: 'assistant',
      parent_tool_use_id: null,
      uuid: randomUUID(),
      message: {
        id: `msg_${process.pid}_${turn}_${Math.random()}`,
        type: 'message',
        role: 'assistant',
        model: 'fake',
        content: [{ type: 'text', text: t }],
        stop_reason: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    });
  const finish = () => {
    keep({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: `reply: ${text}` }] },
    });
    assistant(`reply: ${text}`);
    say({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: `reply: ${text}`,
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      total_cost_usd: 0,
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    completed();
  };
  if (text.includes('[cut-mid]')) {
    // Exits cleanly mid-turn with no result, as Claude Code did on a stream cut.
    assistant('working');
    setTimeout(() => process.exit(0), 200);
    return;
  }
  const hold = /\[hold:([\w-]+)\]/.exec(text);
  if (!hold) return finish();
  assistant('working');
  const timer = setInterval(() => {
    if (!existsSync(join(dir, `release-${hold[1]}`))) return;
    clearInterval(timer);
    finish();
  }, 50);
}

rl.on('close', () => process.exit(0));
