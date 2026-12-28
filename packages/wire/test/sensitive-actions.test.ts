import { describe, expect, it } from 'vitest';
import {
  ACTIONS,
  ACTION_IDS,
  AREAS,
  MAX_DETAILS,
  MAX_QUOTE_LINES,
  MAX_VALUE_CHARS,
  cardOf,
  chatsOf,
  cleanValue,
  type ActionId,
  type Names,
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
  'start.wider-mode': { kind: 'watch', ownMode: 'plan', mode: 'auto' },
  'start.hidden': { kind: 'subagent', prompt: 'p' },
  'start.chat': { kind: 'chat', folder: '/srv/x', name: 'n', prompt: 'p' },
  'chat.send': { chat: 'c1', text: 't' },
  'chat.stop': { chat: 'c1' },
  'chat.snooze': { chat: 'c1', until: 'tomorrow' },
  'chat.read': { chat: 'c1', what: 'history' },
  'chat.change': { chat: 'c1', change: 'Rename', value: 'v' },
  'chat.voice': { chat: 'c1', what: 'Speak' },
  'chat.call': { fromChat: 'c1', toChat: 'c2', text: 't' },
  'job.change': { job: 'j', change: 'Disable', value: 'v' },
  'job.create-lasting': { name: 'n', trigger: 'daily', folder: '/f', does: 'd' },
  'job.create-hidden': { name: 'n', trigger: 'daily', folder: '/f', does: 'd' },
  'job.restricted-command': { name: 'n', kind: 'script', command: 'ls' },
  'job.run-draft': { job: 'j', change: 'c' },
  'job.outside-access': { job: 'j', full: true },
  'webhook.read': { webhook: 'w', what: 'w' },
  'webhook.change': { webhook: 'w', change: 'c', value: 'v' },
  'webhook.subscribe': { target: 'w', filter: 'f', description: 'd' },
  'webhook.secret': { webhook: 'w' },
  'computer.folders': { computer: 'h1', folder: '/f', op: 'add' },
  'computer.components': { computer: 'h1', component: 'voice', op: 'install' },
  'computer.update': { computer: 'h1', force: true },
  'computer.stop': { computer: 'h1' },
  'computer.remove': { computer: 'h1' },
  'computer.rename': { computer: 'h1', name: 'n' },
  'computer.mcp': { computer: 'h1', server: 's', op: 'save', command: 'npx x' },
  'computer.mcp-call': { computer: 'h1', server: 's', tool: 't', arguments: '{}' },
  'computer.screen': { computer: 'h1', change: 'c' },
  'computer.diagnostics': { computer: 'h1', what: 'w' },
  'computer.clean': { computer: 'h1' },
  'account.accounts': { backend: 'claude', change: 'c' },
  'account.keys': { key: 'k', change: 'c' },
  'account.settings': { changes: [{ path: 'timezone', value: 'UTC' }] },
  'account.hooks': { hook: 'h', change: 'c', command: 'x' },
  'account.memory': { memory: 'm', change: 'c' },
  'account.server': { change: 'c' },
  'account.activity': {},
  'account.pair-device': { device: 'd' },
  'account.join-code': {},
  'account.device-token': { label: 'l' },
  'account.interface': { method: 'POST', path: '/api/x' },
};

const names: Names = {
  chat: (id) => (id === 'c1' ? 'Nightly sweep' : undefined),
  computer: (id) => (id === 'h1' ? 'Studio Mac' : undefined),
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
      expect(ACTIONS[id].title.length).toBeGreaterThan(8);
    }
  });

  it('covers every area', () => {
    for (const area of AREAS) {
      expect(ACTION_IDS.some((id) => ACTIONS[id].area === area)).toBe(true);
    }
  });

  it('builds a card from every sample, with the title fixed and no area allowance for a mint', () => {
    for (const id of ACTION_IDS) {
      const card = cardOf({ action: id, subject: SAMPLES[id] }, names);
      expect(card).toMatchObject({
        actionId: id,
        area: ACTIONS[id].area,
        title: ACTIONS[id].title,
      });
      expect(card.canAlways).toBe(!ACTIONS[id].mints);
    }
  });

  it('puts agent text in details and never in a title', () => {
    const mark = 'ZZ-AGENT-TEXT-';
    let shown = 0;
    for (const id of ACTION_IDS) {
      for (const key of Object.keys(SAMPLES[id])) {
        const subject = { ...SAMPLES[id], [key]: hostile(SAMPLES[id][key], mark) };
        if (!ACTIONS[id].subject.safeParse(subject).success) continue;
        const card = cardOf({ action: id, subject }, names);
        expect(card.title).toBe(ACTIONS[id].title);
        expect(card.details.length).toBeLessThanOrEqual(MAX_DETAILS);
        if (JSON.stringify(card.details).includes(mark)) shown += 1;
      }
    }
    expect(shown).toBeGreaterThan(40);
  });

  it('marks exactly the credential-minting actions', () => {
    expect(ACTION_IDS.filter((id) => ACTIONS[id].mints).sort()).toEqual([
      'account.device-token',
      'account.join-code',
      'account.pair-device',
    ]);
  });

  it('says a chat by its title and a computer by its name, and falls back to the id', () => {
    const card = cardOf({ action: 'chat.send', subject: { chat: 'c1', text: 'hi' } }, names);
    expect(card.details[0]).toEqual({ label: 'Chat', value: 'Nightly sweep', kind: 'text' });
    const unknown = cardOf({ action: 'chat.stop', subject: { chat: 'c9' } }, names);
    expect(unknown.details[0]?.value).toBe('c9');
    const there = cardOf({ action: 'computer.stop', subject: { computer: 'h1' } }, names);
    expect(there.details[0]?.value).toBe('Studio Mac');
  });

  it('shows a message as a quote and a folder as a path', () => {
    const send = cardOf({ action: 'chat.send', subject: { chat: 'c1', text: 'hi' } }, names);
    expect(send.details.find((d) => d.label === 'Message')?.kind).toBe('quote');
    const folder = cardOf(
      { action: 'computer.folders', subject: { computer: 'h1', folder: '/f', op: 'add' } },
      names,
    );
    expect(folder.details.find((d) => d.label === 'Folder')?.kind).toBe('path');
  });

  it('names the subagent that asked, cleaned', () => {
    const card = cardOf(
      { action: 'chat.stop', subject: { chat: 'c1' }, askedBy: 'Helper\u202e evil' },
      names,
    );
    expect(card.askedBy).toBe('Helper evil');
  });

  it('refuses a subject the action does not define', () => {
    expect(() =>
      cardOf({ action: 'chat.stop', subject: { chat: 'c1', extra: 1 } }, names),
    ).toThrow();
    expect(() => cardOf({ action: 'chat.stop', subject: {} }, names)).toThrow(/chat.stop/);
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
      const reaches = ACTIONS[id].chats(SAMPLES[id] as never).length > 0;
      expect(reaches).toBe(ACTIONS[id].area === 'other-chats');
    }
  });
});

describe('cleanValue', () => {
  it('removes control and direction-changing characters', () => {
    expect(cleanValue('a\u202eb\u200bc\u0007d', 'text')).toBe('abcd');
  });

  it('folds a text value to one line and keeps a quote’s lines', () => {
    expect(cleanValue('a\n\n  b\tc', 'text')).toBe('a b c');
    expect(cleanValue('a\nb', 'quote')).toBe('a\nb');
  });

  it('cuts a long value and says how much is missing', () => {
    const long = 'x'.repeat(MAX_VALUE_CHARS + 50);
    expect(cleanValue(long, 'text')).toBe(`${'x'.repeat(MAX_VALUE_CHARS)}… (50 more characters)`);
  });

  it('cuts a quote to its first lines', () => {
    const lines = Array.from({ length: MAX_QUOTE_LINES + 5 }, (_, i) => `l${i}`).join('\n');
    const shown = cleanValue(lines, 'quote');
    expect(shown.split('\n').slice(0, MAX_QUOTE_LINES)).toHaveLength(MAX_QUOTE_LINES);
    expect(shown).toContain('more characters');
    expect(shown).not.toContain(`l${MAX_QUOTE_LINES + 4}`);
  });
});
