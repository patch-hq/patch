// A person's archive, pin, snooze or hide belongs to the server's row from the moment it is accepted. A host's
// report of the field is believed once the host says it had applied the request (spec/01 § Host inbox).

import { describe, it, expect } from 'vitest';
import type { WireEvent } from '@patch/wire';
import { HostInbox } from '../src/host-inbox.js';
import { seedChat, stateRig } from './helpers/chat-state-rig.js';
import pino from 'pino';

const quiet = pino({ level: 'silent' });
const FUTURE = 4_000_000_000_000;

async function rig() {
  const r = await stateRig();
  const inbox = new HostInbox({ logger: quiet });
  r.state.connect({
    heldFields: (hostId, chatId, applied) => inbox.heldFields(hostId, chatId, applied),
  });
  inbox.onPersonChange((_host, event) => {
    void r.state.changeByPerson((event as { chatId: string }).chatId, event);
  });
  await seedChat(r, 'c1');
  let tick = 1;
  return {
    ...r,
    inbox,
    /** The person asks; resolves once the server's row shows it. */
    async ask(event: object) {
      const { position } = inbox.append('h1', 'srf', { chatId: 'c1', ...event } as WireEvent);
      await r.state.settled();
      return position;
    },
    /** A host frame, stamped with how much of the inbox the host had applied. */
    async report(fields: object, through?: number, epoch = inbox.epochOf('h1')) {
      await r.observe({
        type: 'chat.state',
        permissionMode: 'auto',
        chatId: 'c1',
        hostId: 'h1',
        folder: '/proj/a',
        lastUpdated: ++tick,
        ...fields,
        ...(through !== undefined ? { inboxApplied: { epoch, through } } : {}),
      });
    },
  };
}

const CASES = [
  {
    name: 'archive',
    request: { type: 'chat.archive_request', archived: true },
    person: { status: 'archived' },
    host: { status: 'active' },
  },
  {
    name: 'delete',
    request: { type: 'chat.delete_request', deleted: true },
    person: { status: 'deleted' },
    host: { status: 'active' },
  },
  {
    name: 'pin',
    request: { type: 'chat.pin_request', pinned: true },
    person: { pinned: true },
    host: { pinned: false, pinnedAt: null },
  },
  {
    name: 'snooze',
    request: { type: 'chat.snooze_request', snoozedUntil: FUTURE },
    person: { snoozedUntil: FUTURE },
    host: { snoozedUntil: null },
  },
  {
    name: 'hide',
    request: { type: 'chat.hide_request', hidden: true },
    person: { hidden: true },
    host: { hidden: false },
  },
] as const;

describe.each(CASES)('$name', ({ request, person, host }) => {
  it('shows at once, and a host frame made before it applied the request cannot undo it', async () => {
    const r = await rig();
    const position = await r.ask(request);
    expect(r.get('c1')).toMatchObject(person);

    await r.report(host);
    await r.report(host, position - 1);
    expect(r.get('c1')).toMatchObject(person);
  });

  it('is the host’s to report once it has applied it, whatever it says (a refusal included)', async () => {
    const r = await rig();
    const position = await r.ask(request);
    await r.report(host, position);
    expect(r.get('c1')).toMatchObject(host);
    // Nothing is held any more.
    await r.report(person, position);
    expect(r.get('c1')).toMatchObject(person);
  });
});

describe('a host frame while a change is held', () => {
  it('still brings the chat’s other fields', async () => {
    const r = await rig();
    await r.ask({ type: 'chat.archive_request', archived: true });
    await r.report({ status: 'active', name: 'Bus tracker' });
    expect(r.get('c1')).toMatchObject({ status: 'archived', name: 'Bus tracker' });
  });

  it('holds one field without holding another', async () => {
    const r = await rig();
    const archived = await r.ask({ type: 'chat.archive_request', archived: true });
    await r.report({ pinned: true, status: 'active' }, archived);
    // The archive was applied, so the host's word on status stands, and nothing held pinned.
    expect(r.get('c1')).toMatchObject({ status: 'active', pinned: true });
  });

  it('is not released by a stamp from another inbox epoch, nor by no stamp', async () => {
    const r = await rig();
    const position = await r.ask({ type: 'chat.archive_request', archived: true });
    await r.report({ status: 'active' }, position + 10, 'some-other-epoch');
    expect(r.get('c1')?.status).toBe('archived');
    await r.report({ status: 'active' });
    expect(r.get('c1')?.status).toBe('archived');
  });

  it('follows the latest request: an archive then an unarchive held together', async () => {
    const r = await rig();
    await r.ask({ type: 'chat.archive_request', archived: true });
    const second = await r.ask({ type: 'chat.archive_request', archived: false });
    expect(r.get('c1')?.status).toBe('active');
    await r.report({ status: 'archived' }, second - 1);
    expect(r.get('c1')?.status).toBe('active');
    await r.report({ status: 'archived' }, second);
    expect(r.get('c1')?.status).toBe('archived');
  });
});

describe('delete', () => {
  it('after an archive the host never applied, is the latest word on status', async () => {
    const r = await rig();
    await r.ask({ type: 'chat.archive_request', archived: true });
    const position = await r.ask({ type: 'chat.delete_request', deleted: true });
    await r.report({ status: 'archived' }, position - 1);
    expect(r.get('c1')?.status).toBe('deleted');
    await r.report({ status: 'deleted' }, position);
    expect(r.get('c1')?.status).toBe('deleted');
  });
});

describe('what a surface is sent', () => {
  it('carries the server’s person fields, not a stale host frame’s', async () => {
    const r = await rig();
    await r.report({ createdAt: 1 });
    await r.ask({ type: 'chat.archive_request', archived: true });
    const frame = {
      type: 'chat.state',
      permissionMode: 'auto',
      chatId: 'c1',
      hostId: 'h1',
      lastUpdated: 99,
      status: 'active',
      pinned: false,
      hidden: false,
      inboxApplied: { epoch: r.inbox.epochOf('h1'), through: -1 },
    } as WireEvent;
    const sent = r.state.gate(frame);
    await r.state.settled();
    expect(sent).toMatchObject({ status: 'archived', pinned: false });
    expect((sent as { archivedAt?: number }).archivedAt).toBeDefined();
  });
});

describe('archive', () => {
  it('stays archived across the host’s stale report, then a host-side message un-archives it', async () => {
    const r = await rig();
    const position = await r.ask({ type: 'chat.archive_request', archived: true });
    // The host reconnects and says what it knew before the request reached it.
    await r.report({ status: 'active' });
    expect(r.get('c1')?.status).toBe('archived');
    // It applies the request, then a person’s message starts the chat again.
    await r.report({ status: 'archived' }, position);
    await r.report({ status: 'active' }, position);
    expect(r.get('c1')?.status).toBe('active');
  });

  it('a running chat’s idle report after the stop does not bring it back', async () => {
    const r = await rig();
    await r.report({ status: 'active', activity: 'running' });
    const position = await r.ask({ type: 'chat.archive_request', archived: true });
    await r.report({ status: 'active', activity: 'idle' }, position - 1);
    expect(r.get('c1')?.status).toBe('archived');
  });

  it('is stamped when it happens, and unarchiving clears the stamp', async () => {
    const r = await rig();
    await r.report({ createdAt: 1 });
    await r.ask({ type: 'chat.archive_request', archived: true });
    expect(r.get('c1')?.archivedAt).toBeDefined();
    await r.ask({ type: 'chat.archive_request', archived: false });
    expect(r.get('c1')?.archivedAt).toBeUndefined();
  });

  it('does not touch a deleted chat', async () => {
    const r = await rig();
    await r.state.changeByPerson('c1', {
      type: 'chat.delete_request',
      chatId: 'c1',
      deleted: true,
    });
    await r.ask({ type: 'chat.archive_request', archived: true });
    expect(r.get('c1')?.status).toBe('deleted');
  });
});
