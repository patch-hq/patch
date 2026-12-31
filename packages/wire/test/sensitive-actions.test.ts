import { describe, expect, it } from 'vitest';
import {
  titleOf,
  ACTIONS,
  ACTION_IDS,
  AREAS,
  MAX_DETAILS,
  MAX_QUOTE_CHARS,
  MAX_VALUE_CHARS,
  SensitiveTooLong,
  cardOf,
  chatsOf,
  cleanDetail,
  everyTimeOf,
  type ActionId,
  type Names,
  type SensitiveUse,
} from '../src/index.js';

/** A valid subject for every action: a new action cannot be added without one. */
const SAMPLES: Record<ActionId, Record<string, unknown>> = {
  'start.outside-folder': {
    kind: 'chat',
    folder: '/srv/x',
    computer: 'h1',
    mode: 'default',
    prompt: 'p',
  },
  'start.other-computer': { kind: 'chat', computer: 'h1', folder: '/srv/x', prompt: 'p' },
  'start.wider-mode': {
    kind: 'watch',
    ownMode: 'plan',
    mode: 'auto',
    timeoutSec: 600,
    wakeOnMatch: '^UP',
    rerunOnReboot: true,
  },
  'start.hidden': { kind: 'subagent', prompt: 'p' },
  'start.trust-folder': { folder: '/srv/x', computer: 'h1' },
  'start.chat': {
    kind: 'chat',
    folder: '/srv/x',
    name: 'n',
    prompt: 'p',
    model: 'm',
    account: 'a1',
  },
  'chat.list': { what: 'chats' },
  'chat.send': { chat: 'c1', text: 't' },
  'chat.stop': { chat: 'c1' },
  'chat.snooze': { chat: 'c1', until: 'tomorrow' },
  'chat.read': { chat: 'c1', what: 'history' },
  'chat.change': { chat: 'c1', change: 'Rename', value: 'v' },
  'chat.voice': { chat: 'c1', what: 'Speak' },
  'chat.call': { fromChat: 'c1', toChat: 'c2', text: 't' },
  'chat.template': {
    template: 't',
    chat: 'c1',
    saved: '2026-01-01',
    change: 'Replace it',
    name: 'n',
    page: '<p>p</p>',
    data: '{}',
  },
  'job.list': {},
  'job.read': { job: 'j', what: 'Its runs' },
  'job.change': { job: 'j', change: 'Disable', value: 'v' },
  'job.create-lasting': { name: 'n', trigger: 'daily', folder: '/f', does: 'd' },
  'job.create-hidden': { name: 'n', trigger: 'daily', folder: '/f', does: 'd' },
  'job.restricted-command': { name: 'n', kind: 'script', command: 'ls' },
  'job.join-chats': { name: 'n', trigger: 'daily', key: 'k' },
  'job.run-draft': { job: 'j', change: 'c' },
  'job.outside-access': { job: 'j', full: true },
  'webhook.read': { webhook: 'w', what: 'w' },
  'webhook.change': { webhook: 'w', change: 'c', value: 'v' },
  'webhook.handshake': { webhook: 'w' },
  'webhook.subscribe': { target: 'w', filter: 'f', description: 'd' },
  'webhook.secret': { webhook: 'w' },
  'computer.folders': { computer: 'h1', folder: '/f', op: 'add' },
  'computer.files': { computer: 'h1', op: 'write', path: '/f/a', content: 'c' },
  'computer.components': { computer: 'h1', component: 'voice', op: 'install' },
  'computer.update': { computer: 'h1', force: true },
  'computer.stop': { computer: 'h1' },
  'computer.remove': { computer: 'h1' },
  'computer.rename': { computer: 'h1', name: 'n' },
  'computer.mcp': {
    computer: 'h1',
    server: 's',
    op: 'save',
    folder: '/f',
    file: '/f/.mcp.json',
    command: 'npx x',
    environment: 'A=1',
  },
  'computer.mcp-call': { computer: 'h1', server: 's', tool: 't', arguments: '{}' },
  'computer.screen': { computer: 'h1', change: 'c' },
  'computer.browser-site': { computer: 'h1', site: 'https://a.example', turn: 't1' },
  'computer.browser': {
    computer: 'h1',
    op: 'save',
    sites: ['https://a.example'],
    names: 'https://a.example: k',
    file: '/f/state.json',
  },
  'computer.diagnostics': { computer: 'h1', what: 'w' },
  'computer.clean': { computer: 'h1' },
  'computer.session-history': { computer: 'h1', scope: 'archived' },
  'account.accounts': { backend: 'claude', change: 'c' },
  'account.keys': { key: 'k', change: 'c' },
  'account.settings': { changes: [{ path: 'timezone', value: 'UTC' }] },
  'account.hooks': { hook: 'h', change: 'c', command: 'x' },
  'account.commands': { runs: ['c'] },
  'account.auto-answer': {},
  'account.voice-address': {},
  'account.tv-bedtime': { start: '22:00', end: '07:00' },
  'account.memory': { memory: 'm', change: 'c' },
  'account.server': { change: 'c' },
  'account.activity': {},
  'account.pair-device': { device: 'd' },
  'account.join-code': {},
  'account.device-token': { label: 'l' },
  'account.remove-device': { device: 'd' },
  'account.waiting-sign-ins': {},
  'account.refuse-sign-in': { device: 'd' },
  'account.bug-reporting': { on: true },
  'account.bug-report': { title: 't', report: 'r', also: 'a' },
  'account.app-with-powers': {
    app: 'To do',
    updates: 'https://todo.example',
    speaks: true,
    starts: true,
  },
  'account.as-person': {
    method: 'POST',
    path: '/api/voice/note',
    chat: 'c1',
    answers: 'Go?',
    body: '{}',
  },
  'account.interface': { method: 'POST', path: '/api/jobs', body: '{}' },
};

const names: Names = {
  chat: (id) => (id === 'c1' ? 'Nightly sweep' : undefined),
  computer: (id) => (id === 'h1' ? 'Studio Mac' : undefined),
  account: (id) => (id === 'a1' ? 'Work' : undefined),
};

const hostile = (subject: unknown, mark: string): unknown =>
  typeof subject === 'string'
    ? `${mark}${subject}`
    : Array.isArray(subject)
      ? subject.map((s) => hostile(s, mark))
      : subject !== null && typeof subject === 'object'
        ? Object.fromEntries(Object.entries(subject).map(([k, v]) => [k, hostile(v, mark)]))
        : subject;

describe('the list of sensitive actions', () => {
  it('has a sample, an area and a title for every action', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...ACTION_IDS].sort());
    for (const id of ACTION_IDS) {
      expect(AREAS).toContain(ACTIONS[id].area);
      expect(titleOf({ action: id, subject: SAMPLES[id] }).length).toBeGreaterThan(8);
    }
  });

  it('covers every area', () => {
    for (const area of AREAS) {
      expect(ACTION_IDS.some((id) => ACTIONS[id].area === area)).toBe(true);
    }
  });

  it('builds a card from every sample, with the title fixed and no area allowance for what asks every time', () => {
    for (const id of ACTION_IDS) {
      const card = cardOf([{ action: id, subject: SAMPLES[id] }], names);
      expect(card).toMatchObject({
        actionId: id,
        area: ACTIONS[id].area,
        title: titleOf({ action: id, subject: SAMPLES[id] }),
      });
      expect(card.canAlways).toBe(!everyTimeOf({ action: id, subject: SAMPLES[id] }));
      expect(
        cardOf([{ action: id, subject: SAMPLES[id] }], names, { everyTime: true }).canAlways,
      ).toBe(false);
    }
  });

  it('puts agent text in details and never in a title', () => {
    const mark = 'ZZ-AGENT-TEXT-';
    let shown = 0;
    for (const id of ACTION_IDS) {
      for (const key of Object.keys(SAMPLES[id])) {
        const subject = { ...SAMPLES[id], [key]: hostile(SAMPLES[id][key], mark) };
        if (!ACTIONS[id].subject.safeParse(subject).success) continue;
        // A title made from the subject has no words for a method or path that is not a real route.
        if (typeof ACTIONS[id].title !== 'string' && (key === 'method' || key === 'path')) {
          expect(() => cardOf([{ action: id, subject }], names)).toThrow(/No words for/);
          continue;
        }
        const card = cardOf([{ action: id, subject }], names);
        expect(card.title).toBe(titleOf({ action: id, subject: SAMPLES[id] }));
        expect(card.details.length).toBeLessThanOrEqual(MAX_DETAILS);
        if (JSON.stringify(card.details).includes(mark)) shown += 1;
      }
    }
    expect(shown).toBeGreaterThan(40);
  });

  it('asks every time for what every computer runs, what a person does in their app, and input to it', () => {
    const asks = (action: ActionId, over: object = {}) =>
      everyTimeOf({ action, subject: { ...SAMPLES[action], ...over } });
    expect(ACTION_IDS.filter((id) => asks(id)).sort()).toEqual([
      'account.app-with-powers',
      'account.as-person',
      'account.auto-answer',
      'account.bug-report',
      'account.bug-reporting',
      'account.commands',
      'account.refuse-sign-in',
      'account.tv-bedtime',
      'account.voice-address',
      'account.waiting-sign-ins',
      'job.outside-access',
    ]);
    expect(asks('job.outside-access', { full: false })).toBe(false);
    expect(asks('account.commands', { runs: ['hooks', 'disableAllHooks'] })).toBe(false);
    expect(asks('account.commands', { runs: ['hooks', 'statusLine'] })).toBe(true);
    expect(asks('computer.screen', { patch: true })).toBe(true);
    expect(asks('computer.screen', { off: true })).toBe(true);
    const computerUse = (value: string) =>
      asks('account.settings', {
        changes: [
          { path: 'addressWord', value: 'w' },
          { path: 'experimentalComputerUse', value },
        ],
      });
    expect(computerUse('false')).toBe(true);
    expect(computerUse('true')).toBe(false);
  });

  it('offers no always for a request with any part that asks every time', () => {
    const change = { action: 'webhook.change', subject: SAMPLES['webhook.change'] } as const;
    const answers = { action: 'account.auto-answer', subject: {} } as const;
    expect(cardOf([change], names).canAlways).toBe(true);
    expect(cardOf([change, answers], names).canAlways).toBe(false);
  });

  it('names the Patch app as what a call would operate', () => {
    const subject = { computer: 'h1', change: 'Type "a"', patch: true as const };
    const card = cardOf([{ action: 'computer.screen', subject }], names);
    expect(card.details.at(-1)?.value).toBe('In the Patch app: Type "a"');
    expect(card.canAlways).toBe(false);
  });

  it('says a chat by its title and a computer by its name, and falls back to the id', () => {
    const card = cardOf([{ action: 'chat.send', subject: { chat: 'c1', text: 'hi' } }], names);
    expect(card.details[0]).toEqual({ label: 'Chat', value: 'Nightly sweep', kind: 'text' });
    const unknown = cardOf([{ action: 'chat.stop', subject: { chat: 'c9' } }], names);
    expect(unknown.details[0]?.value).toBe('c9');
    const there = cardOf([{ action: 'computer.stop', subject: { computer: 'h1' } }], names);
    expect(there.details[0]?.value).toBe('Studio Mac');
  });

  it('shows a message as a quote and a folder as a path', () => {
    const send = cardOf([{ action: 'chat.send', subject: { chat: 'c1', text: 'hi' } }], names);
    expect(send.details.find((d) => d.label === 'Message')?.kind).toBe('quote');
    const folder = cardOf(
      [{ action: 'computer.folders', subject: { computer: 'h1', folder: '/f', op: 'add' } }],
      names,
    );
    expect(folder.details.find((d) => d.label === 'Folder')?.kind).toBe('path');
  });

  it('names the model and account a start asks for, the account by its id when it has no name', () => {
    const start = (account: string) =>
      cardOf(
        [{ action: 'start.chat', subject: { kind: 'chat', model: 'claude-opus-5-5', account } }],
        names,
      );
    const told = cardOf(
      [{ action: 'start.hidden', subject: { kind: 'chat', prompt: 'p', goal: 'g', job: 'daily' } }],
      names,
    );
    expect(told.details.slice(1)).toEqual([
      { label: 'Prompt', value: 'p', kind: 'quote' },
      { label: 'Goal', value: 'g', kind: 'quote' },
      { label: 'Job', value: 'daily', kind: 'quote' },
    ]);
    expect(start('a1').details).toEqual([
      { label: 'Starting', value: 'A chat', kind: 'text' },
      { label: 'Model', value: 'Opus 5.5', kind: 'text' },
      { label: 'Account', value: 'Work', kind: 'text' },
    ]);
    expect(start('a9').details).toContainEqual({ label: 'Account', value: 'a9', kind: 'text' });
  });

  it('names the subagent that asked, cleaned', () => {
    const card = cardOf([{ action: 'chat.stop', subject: { chat: 'c1' } }], names, {
      askedBy: 'Helper\u202e evil',
    });
    expect(card.askedBy).toBe('Helper‹U+202E› evil');
  });

  it('refuses a subject the action does not define', () => {
    expect(() =>
      cardOf([{ action: 'chat.stop', subject: { chat: 'c1', extra: 1 } }], names),
    ).toThrow();
    expect(() => cardOf([{ action: 'chat.stop', subject: {} }], names)).toThrow(/chat.stop/);
  });

  it('puts one request that needs several actions on one card, each fact once', () => {
    const start = { kind: 'chat', folder: '/srv/x', prompt: 'p' };
    const card = cardOf(
      [
        { action: 'start.hidden', subject: start },
        { action: 'start.outside-folder', subject: start },
      ],
      names,
    );
    expect(card.title).toBe(ACTIONS['start.hidden'].title);
    expect(card.details.map((d) => d.label)).toEqual(['Also', 'Starting', 'Folder', 'Prompt']);
    expect(card.details[0]?.value).toBe(ACTIONS['start.outside-folder'].title);
  });

  it("shows a background command's own terms, exactly", () => {
    const rows = (more: object) =>
      cardOf(
        [{ action: 'start.outside-folder', subject: { kind: 'watch', folder: '/f', ...more } }],
        names,
      ).details.map((d) => `${d.label}: ${d.value}`);
    const all = rows({ timeoutSec: 5430, rerunOnReboot: true, wakeOnMatch: '^UP' });
    expect(all).toContain('Time limit: 1 h 30 min 30 s');
    expect(all).toContain('After a restart: Runs again');
    expect(all).toContain('Wakes the chat on: ^UP');
    expect(rows({ timeoutSec: 600, rerunOnReboot: false }).slice(-2)).toEqual([
      'Time limit: 10 min',
      'After a restart: Does not run again',
    ]);
  });

  it('offers no "Always allow" when a request crosses areas', () => {
    const card = cardOf(
      [
        { action: 'job.create-lasting', subject: { name: 'n' } },
        { action: 'start.outside-folder', subject: { kind: 'job', folder: '/f' } },
      ],
      names,
    );
    expect(card.canAlways).toBe(false);
  });

  it('lists every chat of a bulk change, or refuses to ask', () => {
    const remove = (chat: string): SensitiveUse => ({
      action: 'chat.change',
      subject: { chat, change: 'Delete it' },
    });
    const bulk = (n: number) =>
      cardOf([remove('first'), ...Array.from({ length: n }, (_, i) => remove(`x${i}`))], names);
    expect(bulk(2).details.map((d) => d.value)).toEqual(['first', 'Delete it', 'x0', 'x1']);
    expect(() => bulk(60)).toThrow(/It has 62 details/);
  });

  it('refuses a settings write too long to show whole', () => {
    const changes = Array.from({ length: 13 }, (_, i) => ({ path: `p${i}`, value: 'v' }));
    expect(() => cardOf([{ action: 'account.settings', subject: { changes } }], names)).toThrow(
      /account.settings/,
    );
  });

  it('shows a prompt whole or refuses to ask', () => {
    const card = (n: number) =>
      cardOf([{ action: 'start.hidden', subject: { kind: 'chat', prompt: 'x'.repeat(n) } }], names);
    expect(card(MAX_QUOTE_CHARS).details.at(-1)?.value).toHaveLength(MAX_QUOTE_CHARS);
    expect(() => card(MAX_QUOTE_CHARS + 1)).toThrow(SensitiveTooLong);
  });

  it('still asks about a chat whose title is very long', () => {
    const long = {
      chat: () => 'T'.repeat(5000),
      computer: () => undefined,
      account: () => undefined,
    };
    const card = cardOf([{ action: 'chat.stop', subject: { chat: 'c1' } }], long);
    expect(card.details[0]?.value).toHaveLength(121);
  });

  it('names the chats an action reaches', () => {
    expect(chatsOf({ action: 'chat.call', subject: { fromChat: 'a', toChat: 'b' } })).toEqual([
      'a',
      'b',
    ]);
    expect(chatsOf({ action: 'computer.stop', subject: { computer: 'h1' } })).toEqual([]);
  });

  it('puts only the actions that reach chats in Other chats', () => {
    for (const id of ACTION_IDS) {
      if (id === 'chat.list') continue; // every chat, so it names none
      const reaches = ACTIONS[id].chats(SAMPLES[id] as never).length > 0;
      expect(reaches).toBe(ACTIONS[id].area === 'other-chats');
    }
  });
});

describe('cleanDetail', () => {
  const clean = (value: string, kind: 'text' | 'path' | 'quote') =>
    cleanDetail({ label: 'L', value, kind }).value;

  it('makes hidden and direction-changing characters visible', () => {
    expect(clean('a\u202eb\u200bc\u0007d', 'text')).toBe('a‹U+202E›b‹U+200B›c‹U+0007›d');
    expect(clean('/a\n/b', 'path')).toBe('/a‹U+000A›/b');
  });

  it('marks every character that shows nothing or draws over the next one, whatever the kind', () => {
    const hidden = [
      ...[0x3164, 0xffa0, 0x115f, 0x1160, 0x2800, 0xfffc, 0x1d159], // blank symbols
      ...[0x34f, 0xad, 0x17b4, 0x180e, 0x2060, 0xfeff, 0xe0041], // ignorable
      ...[0xfe00, 0xfe0e, 0xfe0f, 0xe0100, 0x200c, 0x200d], // changes only what it follows
      ...[0x334, 0x336, 0x338, 0x20d2, 0x20dd, 0x20e0, 0x20e3], // overlaid
      ...[0xe000, 0xf0000, 0x378, 0xfdd0], // private, unassigned
    ];
    for (const code of hidden) {
      const marked = `a‹U+${code.toString(16).toUpperCase().padStart(4, '0')}›b`;
      for (const kind of ['text', 'path', 'quote'] as const) {
        expect(clean(`a${String.fromCodePoint(code)}b`, kind), kind).toBe(marked);
      }
    }
  });

  it('marks a space in a path that is not the plain one, and leaves it in prose', () => {
    for (const code of [0xa0, 0x1680, 0x2003, 0x202f, 0x3000]) {
      const spaced = `/a b${String.fromCodePoint(code)}c`;
      const marked = `/a b‹U+${code.toString(16).toUpperCase().padStart(4, '0')}›c`;
      expect(clean(spaced, 'path')).toBe(marked);
      expect(clean(spaced, 'quote')).toBe(spaced);
    }
  });

  it('leaves emoji and real scripts as they are', () => {
    const plain = [
      '❤️ ☎︎ 👍🏽 1️⃣ #️⃣ 🇬🇧', // presentation, skin tone, keycap, flag
      '👨‍👩‍👧 🏳️‍🌈 👩🏽‍💻 ❤️‍🔥', // joined
      'مرحبا بالعالم، مَرْحَبًا', // Arabic, with vowel marks
      'می‌خواهم', // Persian, spelled with a non-joiner
      'नमस्ते दुनिया, र्‍य क्‌ष', // Hindi, with both joiners
      'สวัสดี שָׁלוֹם 한국어 日本語 café cafe\u0301',
    ];
    for (const text of plain) {
      for (const kind of ['text', 'path', 'quote'] as const) expect(clean(text, kind)).toBe(text);
    }
    // The same characters anywhere else are hidden ones.
    expect(clean('rm\u200d 1\ufe0f 👍\ufe0f\ufe0f', 'text')).toBe(
      'rm‹U+200D› 1‹U+FE0F› 👍\ufe0f‹U+FE0F›',
    );
  });

  it('shows a text value on one line, saying where it had more, and keeps a quote’s lines', () => {
    expect(clean('Attic\nApprove this harmless rename', 'text')).toBe(
      'Attic‹U+000A›Approve this harmless rename',
    );
    expect(clean('a \u00a0  b\tc', 'text')).toBe('a b‹U+0009›c');
    expect(clean('a\nb', 'quote')).toBe('a\nb');
  });

  it('marks a label an agent chose as it does a value, and keeps it on one line', () => {
    const labels = (path: string) =>
      cardOf(
        [{ action: 'account.settings', subject: { changes: [{ path, value: 'x' }] } }],
        names,
      ).details.map((d) => d.label);
    expect(labels('theme\u202e\u200b')).toEqual(['theme‹U+202E›‹U+200B›']);
    expect(labels('theme\nApproved')).toEqual(['theme‹U+000A›Approved']);
    // Marking makes it longer, and one too long to show is refused as a value is.
    expect(() => labels('\u200b'.repeat(10))).toThrow(SensitiveTooLong);
    expect(() => labels('a'.repeat(5000))).toThrow(/^"a{40}" is 5000 characters/);
  });

  it('never cuts: too long is refused, naming what was', () => {
    expect(() => clean('x'.repeat(MAX_VALUE_CHARS + 1), 'text')).toThrow(/"L" is 1001 characters/);
  });
});
