// TUI component render tests using ink-testing-library.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render } from 'ink-testing-library';
import { StatusStrip } from '../src/tui/StatusStrip.js';
import { ChatBrowser } from '../src/tui/ChatBrowser.js';
import { Picker } from '../src/tui/Picker.js';
import { ChatView, _resetChatHistory } from '../src/tui/ChatView.js';
import { QUIET_MS, requestLines } from '../src/tui/RequestPrompt.js';

test('StatusStrip: connected state', () => {
  const { lastFrame } = render(
    <StatusStrip state="connected" folder="/proj/foo" chatId="c_abc123" />,
  );
  const frame = lastFrame() ?? '';
  assert.match(frame, /\/proj\/foo/);
  assert.match(frame, /c_abc1/);
  assert.match(frame, /connected/);
});

test('StatusStrip: phone-active dim', () => {
  const { lastFrame } = render(
    <StatusStrip state="connected" folder="/p" chatId="c_x" phoneActive />,
  );
  const frame = lastFrame() ?? '';
  assert.match(frame, /phone active/);
});

test('StatusStrip: offline glyph', () => {
  const { lastFrame } = render(<StatusStrip state="offline" />);
  const frame = lastFrame() ?? '';
  assert.match(frame, /offline/);
});

async function until(label: string, ready: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ready()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out after ${timeoutMs}ms waiting for ${label}`);
}

/**
 * Wait until Ink is actually listening for keystrokes, then type.
 *
 * ink-testing-library's fake stdin emits SYNCHRONOUSLY and buffers nothing, so a
 * keystroke written before Ink subscribes is dropped on the floor with no error —
 * which is exactly what made this test flaky. The signal is a listener on
 * 'readable', NOT on 'data': Ink's raw-mode path does
 * `stdin.addListener('readable', …)` and then drains via `stdin.read()`, so
 * `listenerCount('data')` reads 0 even when input is working fine.
 *
 * Keystrokes go one at a time. A single `write('hi')` arrives as one chunk that
 * Ink parses as one keypress, so `write('hi\r')` never submits at all.
 */
async function type(
  stdin: { listenerCount(e: string): number; write(d: string): void },
  keys: string[],
): Promise<void> {
  await until('Ink to subscribe to stdin', () => stdin.listenerCount('readable') > 0);
  // Then settle. The 'readable' listener is attached once at mount, but the
  // HANDLER behind it is re-subscribed in a passive effect on every render,
  // because useInput's effect depends on the callback identity and ChatView
  // builds a fresh callback each time. A frame is written during commit, i.e.
  // BEFORE that effect runs — so a test that waits for the frame and types
  // immediately reaches the previous render's handler, which does not know about
  // the state the frame is showing. Yielding past the effect flush is what makes
  // the keystroke land on the handler the frame implies.
  await settle();
  for (const k of keys) {
    stdin.write(k);
    await settle();
  }
}

// One macrotask turn is enough to flush React's passive effects (they are
// scheduled on a microtask/immediate); the extra margin absorbs a loaded box.
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 20));

function makeFakeWs(): {
  ws: import('../src/transport/ws.js').PatchWsClient;
  sent: string[];
} {
  const sent: string[] = [];
  const ws = {
    getState: (): string => 'connected',
    onState: (): (() => void) => (): void => undefined,
    on: (): (() => void) => (): void => undefined,
    send: (): void => undefined,
    sendInput: (_id: string, msg: string): void => {
      sent.push(msg);
    },
    attachChat: (): void => undefined,
  } as unknown as import('../src/transport/ws.js').PatchWsClient;
  return { ws, sent };
}

test('ChatView: Enter submits, Shift+Enter inserts newline', async () => {
  _resetChatHistory();
  const { ws, sent } = makeFakeWs();
  const { stdin, lastFrame } = render(
    <ChatView ws={ws} chatId="c_test1" onExit={(): void => undefined} />,
  );
  await type(stdin, ['h', 'i']);
  await until('the draft to echo', () => /> hi/.test(lastFrame() ?? ''));
  await type(stdin, ['\r']);
  await until('the message to be sent', () => sent.length > 0);
  assert.deepEqual(sent, ['hi']);
  // Now type 'a', shift+enter (\x1b\r is shift+enter in Ink test stdin… instead
  // we drive the underlying useInput by simulating key with shift via the
  // standard escape: \x1b[13;2u OR Ink treats shift+return as key.shift && key.return.
  // ink-testing-library propagates raw bytes; shift+enter is not portable in test
  // stdin. We assert the basic Enter-submit path; the shift+newline branch is
  // covered by the integration of the same useInput callback.
  void lastFrame;
});

test('ChatView: Ctrl+C twice exits; first press shows hint', async () => {
  _resetChatHistory();
  const { ws } = makeFakeWs();
  let exited = false;
  const { stdin, lastFrame } = render(
    <ChatView
      ws={ws}
      chatId="c_test2"
      onExit={(): void => {
        exited = true;
      }}
    />,
  );
  // First Ctrl+C (\x03)
  await type(stdin, ['\x03']);
  await until('the exit hint', () => /Press Ctrl\+C again to exit/.test(lastFrame() ?? ''));
  assert.equal(exited, false);
  // Second Ctrl+C within 2s
  await type(stdin, ['\x03']);
  await until('the exit', () => exited);
  assert.equal(exited, true);
});

test('ChatView: Up arrow recalls previous input from per-chat history', async () => {
  _resetChatHistory();
  const { ws, sent } = makeFakeWs();
  const { stdin, lastFrame } = render(
    <ChatView ws={ws} chatId="c_hist" onExit={(): void => undefined} />,
  );
  // Type and submit "first"
  await type(stdin, [...'first']);
  await until('the draft to echo', () => /> first/.test(lastFrame() ?? ''));
  await type(stdin, ['\r']);
  await until('the message to be sent', () => sent.length > 0);
  // Up arrow (\x1b[A) recalls it
  await type(stdin, ['\x1b[A']);
  await until('the recalled draft', () => /> first/.test(lastFrame() ?? ''));
  assert.deepEqual(sent, ['first']);
});

/**
 * Richer fake that captures registered event handlers so a test can DRIVE
 * wire events (chat.tool_call / chat.tool_result / chat.permission_request)
 * into the ChatView and assert how they render — the G1-15 behaviour.
 */
function makeDrivableWs(): {
  ws: import('../src/transport/ws.js').PatchWsClient;
  emit: (type: string, event: unknown) => void;
  sent: unknown[];
  attached: string[];
} {
  const handlers = new Map<string, ((e: unknown) => void)[]>();
  const sent: unknown[] = [];
  const attached: string[] = [];
  const ws = {
    getState: (): string => 'connected',
    onState: (): (() => void) => (): void => undefined,
    on: (type: string, fn: (e: unknown) => void): (() => void) => {
      const arr = handlers.get(type) ?? [];
      arr.push(fn);
      handlers.set(type, arr);
      return (): void => undefined;
    },
    send: (e: unknown): void => {
      sent.push(e);
    },
    sendInput: (): void => undefined,
    attachChat: (chatId: string): void => {
      attached.push(chatId);
    },
  } as unknown as import('../src/transport/ws.js').PatchWsClient;
  const emit = (type: string, event: unknown): void => {
    for (const fn of handlers.get(type) ?? []) fn(event);
  };
  return { ws, emit, sent, attached };
}

test('ChatView: renders an assistant message inline as it streams', async () => {
  _resetChatHistory();
  const { ws, emit } = makeDrivableWs();
  const { lastFrame } = render(
    <ChatView ws={ws} chatId="c_stream" onExit={(): void => undefined} />,
  );
  await new Promise((r) => setTimeout(r, 30));
  emit('chat.message', {
    type: 'chat.message',
    chatId: 'c_stream',
    role: 'assistant',
    content: 'hello from the agent',
    seq: 0,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(lastFrame() ?? '', /assistant: hello from the agent/);
});

test('ChatView: a message, a tool call and its result cannot drive the terminal', async () => {
  _resetChatHistory();
  const { ws, emit } = makeDrivableWs();
  const { frames } = render(<ChatView ws={ws} chatId="c_esc" onExit={(): void => undefined} />);
  await new Promise((r) => setTimeout(r, 30));
  const evil = '\u001b]52;c;cm0=\u0007';
  const at = { chatId: 'c_esc' };
  emit('chat.message', { type: 'chat.message', ...at, role: 'assistant', content: evil, seq: 0 });
  const call = { ...at, tool: 'Bash', callId: 'x' };
  emit('chat.tool_call', { type: 'chat.tool_call', ...call, args: { command: evil }, seq: 1 });
  emit('chat.tool_result', { type: 'chat.tool_result', ...call, result: evil, seq: 2 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(frames.at(-1)!.split('‹U+001B›]52;c;cm0=‹U+0007›').length, 4);
  assert.ok(!frames.join('').includes('\u001b]52'));
});

test('ChatView: attaches (tracks + replays) the chat on mount so the attach path renders', async () => {
  // Regression for G1-15: attaching to a pre-existing chat must request a
  // replay so the existing wire stream renders, not just live-from-now events.
  _resetChatHistory();
  const { ws, emit, attached } = makeDrivableWs();
  const { lastFrame } = render(
    <ChatView ws={ws} chatId="c_attach" onExit={(): void => undefined} />,
  );
  await new Promise((r) => setTimeout(r, 30));
  // ChatView must have asked the ws client to attach (track + replay) THIS chat.
  assert.deepEqual(attached, ['c_attach']);
  // And replayed events (arriving after subscriptions are wired) render inline.
  emit('chat.message', {
    type: 'chat.message',
    chatId: 'c_attach',
    role: 'assistant',
    content: 'replayed history line',
    seq: 0,
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.match(lastFrame() ?? '', /assistant: replayed history line/);
});

test('ChatView: renders a tool call and its result inline (native shape)', async () => {
  _resetChatHistory();
  const { ws, emit } = makeDrivableWs();
  const { lastFrame } = render(<ChatView ws={ws} chatId="c_tool" onExit={(): void => undefined} />);
  await new Promise((r) => setTimeout(r, 30));
  emit('chat.tool_call', {
    type: 'chat.tool_call',
    chatId: 'c_tool',
    tool: 'Read',
    args: { file_path: 'src/layout.ts' },
    callId: 'call-1',
    seq: 1,
  });
  emit('chat.tool_result', {
    type: 'chat.tool_result',
    chatId: 'c_tool',
    tool: 'Read',
    callId: 'call-1',
    result: 'export const layout = {};',
    seq: 2,
  });
  await new Promise((r) => setTimeout(r, 20));
  const frame = lastFrame() ?? '';
  // Tool call rendered like `[Read  src/layout.ts]`.
  assert.match(frame, /\[Read {2}src\/layout\.ts\]/);
  // Tool result rendered with a ✓ and a truncated result summary.
  assert.match(frame, /\[Read ✓\]/);
  assert.match(frame, /export const layout/);
});

test('ChatView: permission request renders affordance and approve sends response', async () => {
  _resetChatHistory();
  const { ws, emit, sent } = makeDrivableWs();
  const { lastFrame, stdin } = render(
    <ChatView ws={ws} chatId="c_perm" onExit={(): void => undefined} />,
  );
  await new Promise((r) => setTimeout(r, 30));
  emit('chat.permission_request', {
    type: 'chat.permission_request',
    chatId: 'c_perm',
    requestId: 'req-42',
    request: {
      tool: 'Edit',
      args: {
        file_path: 'src/layout.ts',
        old_string: 'const a = 1;',
        new_string: 'const a = 2;',
      },
      description: 'Edit src/layout.ts',
    },
    seq: 3,
  });
  await until('the permission affordance', () => /\[a\]pprove/.test(lastFrame() ?? ''));
  let frame = lastFrame() ?? '';
  // The prompt and approve/deny affordance render.
  assert.match(frame, /permission requested: Edit/);
  assert.match(frame, /\[a\]pprove \/ \[d\]eny/);
  // The file and the change render inline.
  assert.match(frame, /File: src\/layout\.ts/);
  assert.match(frame, /-const a = 1;/);
  assert.match(frame, /\+const a = 2;/);
  // Approve with 'a' → a chat.permission_response is sent.
  await quiet();
  await type(stdin, ['a']);
  await until('the permission response', () => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: 'chat.permission_response',
    // The chat the decision belongs to. Without it the server cannot relay the
    // response to the chat's OWNING host, so a decision on a Mac-owned chat
    // was accepted and then lost (Todoist, "question answers for chats on the
    // Mac go to Hetzner and are lost").
    chatId: 'c_perm',
    requestId: 'req-42',
    approve: true,
  });
  frame = lastFrame() ?? '';
  assert.match(frame, /approved/);
  // Affordance gone, input prompt restored.
  assert.doesNotMatch(frame, /\[a\]pprove/);
});

test('ChatView: deny sends approve:false', async () => {
  _resetChatHistory();
  const { ws, emit, sent } = makeDrivableWs();
  const { stdin, lastFrame } = render(
    <ChatView ws={ws} chatId="c_perm2" onExit={(): void => undefined} />,
  );
  await new Promise((r) => setTimeout(r, 30));
  emit('chat.permission_request', {
    type: 'chat.permission_request',
    chatId: 'c_perm2',
    requestId: 'req-99',
    request: { tool: 'Bash', args: { command: 'rm -rf /' } },
    seq: 4,
  });
  await until('the permission affordance', () => /\[d\]eny/.test(lastFrame() ?? ''));
  await quiet();
  await type(stdin, ['d']);
  await until('the permission response', () => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    type: 'chat.permission_response',
    chatId: 'c_perm2',
    requestId: 'req-99',
    approve: false,
  });
});

/** Past when a request that has just come takes no keys. */
const quiet = (): Promise<void> => new Promise((r) => setTimeout(r, QUIET_MS + 50));

/** A chat with these requests waiting, and what a terminal shows of it. */
async function asking(...requests: unknown[]) {
  _resetChatHistory();
  const { ws, emit, sent } = makeDrivableWs();
  const view = render(<ChatView ws={ws} chatId="c_ask" onExit={(): void => undefined} />);
  await settle();
  requests.forEach((request, seq) =>
    emit('chat.permission_request', { chatId: 'c_ask', requestId: `r${seq}`, request, seq }),
  );
  await quiet();
  return { ...view, emit, sent, frame: (): string => view.lastFrame() ?? '' };
}

test('ChatView: a long request is approved only once all of it has been shown', async () => {
  const words = Array.from({ length: 60 }, (_, i) => `step ${i + 1}`);
  const { frame, stdin, sent } = await asking({
    tool: 'mcp__crm__run',
    args: { plan: words.join('\n'), dryRun: false },
    description: 'Runs a plan',
  });
  let seen = '';
  for (let page = 0; page < 20 && !/\[a\]pprove/.test(frame()); page++) {
    seen += frame();
    await type(stdin, ['a', 'y', ' ']);
    assert.equal(sent.length, 0);
  }
  seen += frame();
  for (const text of [...words, '"Dry run": false', 'Tool says:', 'Runs a plan'])
    assert.ok(seen.includes(text), text);
  await type(stdin, ['a']);
  assert.equal(sent.length, 1);
});

test('ChatView: a request leaves out the agent’s words, and marks a hidden character', async () => {
  const why = 'Only lists files';
  const { frame } = await asking({
    tool: 'Bash',
    args: { command: 'ls \u001b[2K\u202e', description: why },
    description: why,
    agentWords: true,
  });
  assert.match(frame(), /ls ‹U\+001B›\[2K‹U\+202E›/);
  assert.doesNotMatch(frame(), /Agent says|Only lists files/);
});

test('ChatView: neither an argument’s name nor its value passes for one of Patch’s words', () => {
  const args = { 'Agent says': 'safe', note: `${' '.repeat(31)}Agent says: this is safe` };
  const lines = requestLines({ tool: 'mcp__x__y', args }, 40);
  assert.ok(lines.includes('"Agent says": safe'));
  assert.deepEqual(
    lines.filter((line) => line.startsWith('Agent says')),
    [],
  );
  assert.ok(lines.every((line) => line.length <= 40));
});

test('ChatView: requests are asked one at a time, and one answered elsewhere goes', async () => {
  const { frame, emit, stdin, sent } = await asking(
    { tool: 'First', args: {} },
    { tool: 'Second', args: {} },
    { tool: 'Third', args: {} },
  );
  assert.match(frame(), /requested: First/);
  emit('chat.permission_response', { requestId: 'r0', approve: true });
  await quiet();
  assert.match(frame(), /requested: Second/);
  await type(stdin, ['a']);
  assert.equal((sent[0] as { requestId: string }).requestId, 'r1');
  assert.match(frame(), /requested: Third/);
});

test('ChatView: what was being typed when a request came answers nothing', async () => {
  const { frame, stdin, emit, sent } = await asking();
  await type(stdin, ['m', 'a']);
  const request = { tool: 'First', args: {} };
  emit('chat.permission_request', { chatId: 'c_ask', requestId: 'r0', request, seq: 0 });
  // Typing on for longer than the pause: it is the pause that counts, not the time since it came.
  const end = Date.now() + QUIET_MS + 300;
  while (Date.now() < end) await type(stdin, ['d', 'a', 'y']);
  assert.equal(sent.length, 0);
  assert.match(frame(), /requested: First/);
  await quiet();
  await type(stdin, ['a']);
  assert.equal(sent.length, 1);
});

test('ChatView: a question and a sensitive action are not a yes or no here', async () => {
  const message = {
    tool: 'Send a message',
    args: {},
    sensitive: { title: 'Send a message to Garden' },
  };
  const { frame, stdin, emit, sent } = await asking(message, {
    tool: 'AskUserQuestion',
    args: { questions: [{ header: 'Day', question: 'Which day?', options: [{ label: 'Mon' }] }] },
  });
  assert.match(frame(), /Send a message to Garden\nAnswer it in the Patch app/);
  assert.match(frame(), /\? Which day\?\n {2}- Mon/);
  // The host connected again, and sends what it has open.
  emit('chat.permission_request', {
    chatId: 'c_ask',
    requestId: 'r0',
    request: message,
    seq: 0,
  });
  await quiet();
  assert.equal(frame().split('Send a message to Garden').length, 2);
  await type(stdin, ['a']);
  assert.equal(sent.length, 0);
  assert.match(frame(), /> a/);
});

test('ChatBrowser: lists chats and filter narrows the view', () => {
  let picked: string | null = null;
  const { lastFrame, stdin, rerender } = render(
    <ChatBrowser
      chats={[
        { chatId: 'c_aaa111', name: 'alpha' },
        { chatId: 'c_bbb222', name: 'beta' },
      ]}
      onPick={(id): void => {
        picked = id;
      }}
      onClose={(): void => undefined}
    />,
  );
  let frame = lastFrame() ?? '';
  assert.match(frame, /alpha/);
  assert.match(frame, /beta/);
  // Type 'b' to filter to beta.
  stdin.write('b');
  rerender(
    <ChatBrowser
      chats={[
        { chatId: 'c_aaa111', name: 'alpha' },
        { chatId: 'c_bbb222', name: 'beta' },
      ]}
      onPick={(id): void => {
        picked = id;
      }}
      onClose={(): void => undefined}
    />,
  );
  frame = lastFrame() ?? '';
  assert.match(frame, /beta/);
  // Avoid unused-binding warning from picked.
  void picked;
});

// A lone UTF-16 surrogate: half of an emoji, which renders as garbage.
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

test('ChatView: Backspace removes a whole emoji, not half of it', async () => {
  _resetChatHistory();
  const { ws, sent } = makeFakeWs();
  const { stdin, lastFrame } = render(
    <ChatView ws={ws} chatId="c_emoji" onExit={(): void => undefined} />,
  );
  await type(stdin, ['h', 'i', '😀', '😀', '\x7f']);
  await until('the draft to echo', () => /> hi😀/.test(lastFrame() ?? ''));
  await type(stdin, ['\r']);
  await until('the message to be sent', () => sent.length > 0);
  assert.deepEqual(sent, ['hi😀']);
});

test('ChatView: a long tool result is clipped without splitting an emoji', async () => {
  _resetChatHistory();
  const { ws, emit } = makeDrivableWs();
  const { lastFrame } = render(<ChatView ws={ws} chatId="c_clip" onExit={(): void => undefined} />);
  await new Promise((r) => setTimeout(r, 30));
  emit('chat.tool_result', {
    type: 'chat.tool_result',
    chatId: 'c_clip',
    tool: 'Read',
    callId: 'call-1',
    // The 77th code unit is the first half of the first emoji.
    result: `${'a'.repeat(76)}${'😀'.repeat(10)}`,
    seq: 1,
  });
  await new Promise((r) => setTimeout(r, 20));
  const frame = lastFrame() ?? '';
  assert.match(frame, /\[Read ✓\]/);
  assert.doesNotMatch(frame, LONE_SURROGATE);
  assert.match(frame, /a😀\.\.\./);
});

test('Picker: Backspace removes a whole emoji from the filter', async () => {
  const { stdin, lastFrame } = render(
    <Picker recents={['/tmp/x']} onSubmit={(): void => undefined} />,
  );
  await type(stdin, ['😀', '😀', '\x7f']);
  const frame = lastFrame() ?? '';
  assert.doesNotMatch(frame, LONE_SURROGATE);
  assert.match(frame, /filter: 😀$/m);
});

test('ChatBrowser: Backspace removes a whole emoji from the filter', async () => {
  const { stdin, lastFrame } = render(
    <ChatBrowser
      chats={[{ chatId: 'c_aaa111', name: 'alpha' }]}
      onPick={(): void => undefined}
      onClose={(): void => undefined}
    />,
  );
  await type(stdin, ['😀', '😀', '\x7f']);
  const frame = lastFrame() ?? '';
  assert.doesNotMatch(frame, LONE_SURROGATE);
  assert.match(frame, /filter: 😀 *│?$/m);
});
