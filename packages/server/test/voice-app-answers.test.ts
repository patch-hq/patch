// What a voice-only app may answer on a call (spec/07 § Voice-only app → What its credential can do): a plain card or
// the agent's question, for the chat of a call that surface holds now, and nothing wider. The server judges each
// answer when it arrives, on the real socket and the real host-card record.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket from 'ws';
import { generateUserKeypair, mintSurfaceCredential } from '@patch/auth';
import { WIRE_PROTOCOL_VERSION, type CallRecord } from '@patch/wire';
import { buildAll, type BuiltApp } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { voiceAnswers } from '../src/permissions/voice-answers.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const account = generateUserKeypair(() => new Uint8Array(32).fill(81));
const device = generateUserKeypair(() => new Uint8Array(32).fill(82));

const record = (over: Partial<CallRecord> = {}): CallRecord => ({
  callId: 'call-1',
  kind: 'direct',
  chatId: 'called',
  state: 'live',
  surfaceId: 'voice-1',
  surfaceKind: 'voice-app',
  sessionId: null,
  startedAt: 5,
  rev: 1,
  ...over,
});

const QUESTIONS = {
  questions: [
    {
      question: 'Which one?',
      header: 'Pick',
      multiSelect: false,
      options: [
        { label: 'A', description: 'a' },
        { label: 'B', description: 'b' },
      ],
    },
  ],
};

describe('voice-app answers', () => {
  let dir: string;
  let hostLink: InProcessHostLink;
  let built: BuiltApp;
  let voice: string;
  let phone: string;
  let listening: AddressInfo | null = null;
  let rev = 1;

  const mint = (surfaceId: string, surfaceKind: 'voice-app' | 'mobile'): Promise<string> =>
    mintSurfaceCredential({
      userPrivateKey: account.privateKey,
      surfaceId,
      surfaceKind,
      label: surfaceId,
      surfacePubkey: device.publicKey,
    });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'patch-voice-answers-'));
    const registry = Registry.load(dir);
    registry.bootstrapAccount({ keypair: account });
    for (const [surfaceId, surfaceKind] of [
      ['voice-1', 'voice-app'],
      ['phone-1', 'mobile'],
    ] as const) {
      registry.upsertSurface({ surfaceId, surfaceKind, label: surfaceId, issuedAt: 1 });
    }
    hostLink = new InProcessHostLink();
    built = await buildAll({
      logger: false,
      registry,
      hostLink,
      internalToken: 'voice-answers-secret-0123456789',
    });
    listening = null;
    rev = 1;
    voice = await mint('voice-1', 'voice-app');
    phone = await mint('phone-1', 'mobile');
    for (const chatId of ['called', 'other']) {
      await hostLink.emit({ type: 'chat.spawned', hostId: 'd1', chatId, folder: '/work/proj' });
      await hostLink.emit({
        type: 'chat.state',
        chatId,
        hostId: 'd1',
        folder: '/work/proj',
        status: 'active',
        permissionMode: 'default',
        lastUpdated: 100,
      });
    }
  });
  afterEach(async () => {
    await built.app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const callOn = (chatId: string, state: CallRecord['state'] = 'live') =>
    hostLink.emit({ type: 'call.record', record: record({ chatId, state, rev: ++rev }) });

  /** A card the host shows: a plain tool, a question, or a request of Patch's own. */
  const ask = (requestId: string, chatId: string, kind: 'tool' | 'question' | 'folder' = 'tool') =>
    hostLink.emit({
      type: 'chat.permission_request',
      chatId,
      requestId,
      seq: 1,
      request:
        kind === 'question'
          ? { tool: 'AskUserQuestion', args: QUESTIONS }
          : kind === 'folder'
            ? {
                tool: 'Trust a folder',
                args: {},
                access: {
                  request: 'folder.trust',
                  group: 'files',
                  title: 'Trust a folder',
                  details: [],
                },
              }
            : { tool: 'Bash', args: { command: 'ls' } },
    });

  async function open(token: string) {
    if (!listening) {
      await built.app.listen({ port: 0, host: '127.0.0.1' });
      listening = built.app.server.address() as AddressInfo;
    }
    const ws = new WebSocket(`ws://127.0.0.1:${listening.port}/ws`);
    const seen: Record<string, unknown>[] = [];
    ws.on('message', (d) => {
      const event = JSON.parse(d.toString()) as Record<string, unknown>;
      seen.push(event);
      if (event['type'] === 'auth.challenge') ws.send(JSON.stringify({ type: 'auth.proof' }));
    });
    await new Promise<void>((r) => ws.once('open', () => r()));
    ws.send(
      JSON.stringify({
        type: 'hello',
        clientType: 'surface-mobile',
        clientVersion: '0',
        auth: token,
        protocol: WIRE_PROTOCOL_VERSION,
        deviceId: `d-${token.slice(-6)}`,
        deviceName: 'Pixel',
      }),
    );
    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 80));
    await settle();
    return { ws, seen, settle, send: (f: object) => ws.send(JSON.stringify(f)) };
  }

  const reachedHost = () =>
    hostLink.sent.filter((f) => f.event.type === 'chat.permission_response');
  const refusals = (seen: Record<string, unknown>[]) =>
    seen.filter(
      (e) => e['type'] === 'chat.error' && (e['error'] as { code: string }).code === 'forbidden',
    );

  it('answers a plain card, and a question, of the chat of its live call', async () => {
    await callOn('called');
    await ask('r1', 'called');
    await ask('r2', 'called');
    await ask('q1', 'called', 'question');
    const v = await open(voice);
    try {
      v.send({
        type: 'chat.permission_response',
        chatId: 'called',
        requestId: 'r1',
        approve: true,
        decision: 'approve',
      });
      v.send({
        type: 'chat.permission_response',
        chatId: 'called',
        requestId: 'r2',
        approve: false,
        decision: 'deny',
      });
      v.send({
        type: 'chat.permission_response',
        chatId: 'called',
        requestId: 'q1',
        approve: true,
        decision: 'approve_with_edits',
        editedNewString: JSON.stringify({ 'Which one?': 'A' }),
      });
      await v.settle();
      expect(reachedHost().map((f) => (f.event as { requestId: string }).requestId)).toEqual([
        'r1',
        'r2',
        'q1',
      ]);
      expect(refusals(v.seen)).toEqual([]);
    } finally {
      v.ws.close();
    }
  });

  describe('refuses, with the 403 the app already gets, and does not pass it to the host', () => {
    const expectRefused = async (
      frame: object,
      setup: () => Promise<void> = async () => {},
    ): Promise<void> => {
      await setup();
      const v = await open(voice);
      try {
        v.send({ type: 'chat.permission_response', approve: true, decision: 'approve', ...frame });
        await v.settle();
        expect(reachedHost()).toEqual([]);
        expect(refusals(v.seen).length).toBeGreaterThan(0);
      } finally {
        v.ws.close();
      }
    };

    it('a request of another chat than the call’s', async () => {
      await expectRefused({ chatId: 'other', requestId: 'r1' }, async () => {
        await callOn('called');
        await ask('r1', 'other');
      });
    });

    it('a request of another chat, when the answer says it is of the call’s chat', async () => {
      await expectRefused({ chatId: 'called', requestId: 'r1' }, async () => {
        await callOn('called');
        await ask('r1', 'other');
      });
    });

    it('when it holds no call', async () => {
      await expectRefused({ chatId: 'called', requestId: 'r1' }, () => ask('r1', 'called'));
    });

    it('when its call has ended', async () => {
      await expectRefused({ chatId: 'called', requestId: 'r1' }, async () => {
        await callOn('called');
        await ask('r1', 'called');
        await callOn('called', 'ended');
      });
    });

    it('when its call moved to another chat', async () => {
      await expectRefused({ chatId: 'called', requestId: 'r1' }, async () => {
        await callOn('called');
        await ask('r1', 'called');
        await callOn('other');
      });
    });

    it('when another surface holds the call', async () => {
      await expectRefused({ chatId: 'called', requestId: 'r1' }, async () => {
        await hostLink.emit({
          type: 'call.record',
          record: record({ surfaceId: 'phone-1', surfaceKind: 'mobile' }),
        });
        await ask('r1', 'called');
      });
    });

    it('a request of Patch itself, such as trusting a folder, allowed or denied', async () => {
      const setup = async () => {
        await callOn('called');
        await ask('r1', 'called', 'folder');
      };
      await expectRefused({ chatId: 'called', requestId: 'r1' }, setup);
      await expectRefused({ chatId: 'called', requestId: 'r1', approve: false, decision: 'deny' });
    });

    it('a request the host never showed', async () => {
      await expectRefused({ chatId: 'called', requestId: 'nope' }, () => callOn('called'));
    });

    it('an answer that allows from now on, or at a wider level', async () => {
      const setup = async () => {
        await callOn('called');
        await ask('r1', 'called');
      };
      await expectRefused(
        { chatId: 'called', requestId: 'r1', decision: 'approve_with_session_allow' },
        setup,
      );
      await expectRefused({ chatId: 'called', requestId: 'r1', level: 'chat' });
      await expectRefused({ chatId: 'called', requestId: 'r1', level: 'all-agents' });
    });

    it('edited content on a card that is no question', async () => {
      await expectRefused(
        {
          chatId: 'called',
          requestId: 'r1',
          decision: 'approve_with_edits',
          editedNewString: 'rm -rf /',
        },
        async () => {
          await callOn('called');
          await ask('r1', 'called');
        },
      );
    });

    it('fields that are a person’s or the host’s: a check, a notice, a reason, an echo', async () => {
      const setup = async () => {
        await callOn('called');
        await ask('r1', 'called');
      };
      await expectRefused({ chatId: 'called', requestId: 'r1', notice: 'words' }, setup);
      await expectRefused({ chatId: 'called', requestId: 'r1', reason: 'because' });
      await expectRefused({ chatId: 'called', requestId: 'r1', by: 'expiry' });
      await expectRefused({ chatId: 'called', requestId: 'r1', withdrawn: true });
    });

    it('an answer that names no chat', async () => {
      await expectRefused({ requestId: 'r1' }, async () => {
        await callOn('called');
        await ask('r1', 'called');
      });
    });
  });

  // The app sends an answer as a `change` and waits for this: without it a refused card stays greyed with no reason.
  it('is told what became of an answer it sent as a change, taken or refused', async () => {
    await callOn('called');
    await ask('r1', 'called');
    await ask('r2', 'other');
    const v = await open(voice);
    const answer = (id: string, chatId: string, requestId: string): void =>
      v.send({
        type: 'change',
        id,
        event: {
          type: 'chat.permission_response',
          chatId,
          requestId,
          approve: true,
          decision: 'approve',
        },
      });
    try {
      answer('c1', 'called', 'r1');
      answer('c2', 'other', 'r2');
      await v.settle();
      expect(v.seen.filter((e) => e['type'] === 'change.result')).toEqual([
        { type: 'change.result', id: 'c1', outcome: 'done' },
        {
          type: 'change.result',
          id: 'c2',
          outcome: 'refused',
          message: 'This call is not on that chat.',
        },
      ]);
    } finally {
      v.ws.close();
    }
  });

  it('keeps a question open only on the chat of its call', async () => {
    await callOn('called');
    const v = await open(voice);
    try {
      v.send({ type: 'chat.question_activity', chatId: 'other' });
      await v.settle();
      expect(hostLink.sent.filter((f) => f.event.type === 'chat.question_activity')).toEqual([]);
      expect(refusals(v.seen).length).toBe(1);
      v.send({ type: 'chat.question_activity', chatId: 'called' });
      await v.settle();
      expect(hostLink.sent.filter((f) => f.event.type === 'chat.question_activity')).toHaveLength(
        1,
      );
    } finally {
      v.ws.close();
    }
  });

  it('leaves a person’s app answering any card', async () => {
    await ask('r1', 'other');
    const p = await open(phone);
    try {
      p.send({
        type: 'chat.permission_response',
        chatId: 'other',
        requestId: 'r1',
        approve: true,
        decision: 'approve',
      });
      await p.settle();
      expect(reachedHost()).toHaveLength(1);
    } finally {
      p.ws.close();
    }
  });

  it('is sent a request or a question only for the chat of its live call', async () => {
    await callOn('called');
    const v = await open(voice);
    try {
      v.send({
        type: 'feed.follow',
        follow: [
          { chatId: 'called', after: -1 },
          { chatId: 'other', after: -1 },
        ],
      });
      await v.settle();
      v.seen.length = 0;
      await ask('mine', 'called');
      await ask('theirs', 'other');
      await ask('their-question', 'other', 'question');
      await v.settle();
      const text = JSON.stringify(v.seen);
      expect(text).toContain('mine');
      expect(text).not.toContain('theirs');
      expect(text).not.toContain('their-question');
      // Once its call has moved, the old chat's are no longer sent.
      await callOn('other');
      await v.settle();
      v.seen.length = 0;
      await ask('left-behind', 'called');
      await v.settle();
      expect(JSON.stringify(v.seen)).not.toContain('left-behind');
    } finally {
      v.ws.close();
    }
  });
});

describe('voiceAnswers', () => {
  const base = {
    type: 'chat.permission_response' as const,
    chatId: 'c',
    requestId: 'r',
    approve: true,
    decision: 'approve' as const,
  };
  const gate = (
    over: {
      held?: string[];
      held_request?: boolean;
      chat?: string;
      kind?: string;
      question?: boolean;
    } = {},
  ) =>
    voiceAnswers({
      heldBy: () => new Set(over.held ?? ['c']),
      approvals: { has: () => over.held_request === true },
      hostCards: {
        chatOf: () => over.chat ?? 'c',
        requestOf: () => over.kind as never,
        isQuestion: () => over.question === true,
      },
    });

  it('passes a plain allow and deny', () => {
    expect(gate()(base, 's')).toBeNull();
    expect(gate()({ ...base, approve: false, decision: 'deny' }, 's')).toBeNull();
  });
  it('refuses a request the server holds for a person, whatever chat', () => {
    expect(gate({ held_request: true })(base, 's')).toMatchObject({
      why: 'a request for agent access',
    });
    expect(
      gate({ held_request: true })({ ...base, approve: false, decision: 'deny' }, 's'),
    ).not.toBeNull();
  });
  it('refuses a sensitive card of the host', () => {
    expect(gate({ kind: 'folder.trust' })(base, 's')).not.toBeNull();
  });
  it('takes edits only on a question, with an answer', () => {
    const edit = { ...base, decision: 'approve_with_edits' as const, editedNewString: '{}' };
    expect(gate({ question: true })(edit, 's')).toBeNull();
    expect(gate()(edit, 's')).not.toBeNull();
    const { editedNewString: _e, ...noChoice } = edit;
    expect(gate({ question: true })(noChoice, 's')).not.toBeNull();
  });
  it('refuses a boolean that disagrees with the decision', () => {
    expect(gate()({ ...base, approve: false }, 's')).not.toBeNull();
    expect(gate()({ ...base, approve: true, decision: 'deny' }, 's')).not.toBeNull();
  });
  it('reads an old answer, with no decision, by its boolean', () => {
    const { decision: _d, ...old } = base;
    expect(gate()(old, 's')).toBeNull();
  });
});
