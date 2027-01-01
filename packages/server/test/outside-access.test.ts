import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { markWebhookText, type ChatInputEvent, type JobSource, type WireEvent } from '@patch/wire';
import type { WebSocket } from 'ws';
import { HostInbox } from '../src/host-inbox.js';
import { Job, type JobTriggerInput } from '@patch/wire/jobs';
import { wireFor, withWebhookMark } from '../src/jobs/build.js';
import type { LiveFire } from '../src/jobs/fire.js';
import { defaultPromptText } from '../src/prompt-text.js';
import {
  alwaysAsksFor,
  needsRestrictingHost,
  startsRestricted,
  withGrant,
} from '../src/jobs/outside-access.js';
import { grantedWork } from '../src/jobs/grants.js';
import { JobStore } from '../src/jobs/store.js';
import { EPOCH, newLink } from './host-link-fixture.js';

const fire: WireEvent = {
  type: 'chat.input',
  chatId: 'c1',
  message: 'm',
  localId: 'l1',
  source: { kind: 'job', jobId: 'j1', mark: 'abc' },
};

describe('what a host is told', () => {
  it('grants only marked fires, and takes a grant back', () => {
    expect(needsRestrictingHost(fire)).toBe(true);
    const granted = withGrant(fire, true);
    expect(granted).toHaveProperty('source.access', 'full');
    expect(needsRestrictingHost(granted)).toBe(false);
    expect(withGrant(granted, false)).toEqual(fire);
  });
});

describe('a fire written without a mark', () => {
  const fire = (trigger: 'webhook' | 'cron'): LiveFire => ({
    id: 'f1',
    jobId: 'j1',
    trigger,
    createdAt: 0,
    state: 'queued',
    payloadDigest: '',
    slot: false,
    delivery: {
      kind: 'chat',
      actionType: 'continue',
      hostId: 'd1',
      chatId: 'c1',
      localId: 'l1',
      message: 'do this',
      source: { kind: 'job', jobId: 'j1' },
    },
  });

  it('is marked before it is sent, so it is restricted without a grant', () => {
    const event = wireFor(withWebhookMark(fire('webhook'), undefined), {
      chatKnown: true,
      promptText: defaultPromptText,
    });
    expect(needsRestrictingHost(event)).toBe(true);
    const sent = event as ChatInputEvent;
    const mark = (sent.source as JobSource).mark as string;
    expect(sent.message).toBe(markWebhookText('do this', mark));
  });

  it('is left alone when no webhook made it', () => {
    const f = fire('cron');
    expect(withWebhookMark(f, undefined)).toBe(f);
  });
});

describe('what leaves for a host', () => {
  /** A link to one host on `protocol`, and the inbox events it was handed. */
  const linked = (protocol: number, granted: boolean, everywhere = false) => {
    const got: WireEvent[] = [];
    const inbox = new HostInbox({ logger: pino({ level: 'silent' }) });
    const link = newLink({ inbox });
    link.setAlwaysAsks(
      alwaysAsksFor(
        () => (everywhere ? 'settings' : 'ask'),
        { get: () => (granted ? { outsideAccess: 'granted' } : undefined) },
        { get: () => undefined },
      ),
    );
    const socket = {
      OPEN: 1,
      readyState: 1,
      send: (text: string) => got.push((JSON.parse(text) as { event: WireEvent }).event),
      on: () => socket,
      once: () => socket,
      close: () => undefined,
      terminate: () => undefined,
      ping: () => undefined,
    };
    link.attach(socket as unknown as WebSocket, 'd1', { ...EPOCH, protocol });
    got.length = 0;
    return { link, got };
  };

  it('states the grant as it stands when the run is sent', () => {
    const { link, got } = linked(21, true);
    link.sendTo('d1', '_server', fire);
    expect(got).toHaveLength(1);
    expect(got[0]).toHaveProperty('source.access', 'full');
    link.close();
  });

  it('drops every mark when the account lets webhooks follow its settings', () => {
    const { link, got } = linked(21, false, true);
    const marked = {
      ...fire,
      restricted: true,
      source: { ...(fire as ChatInputEvent).source, restricted: true },
    } as WireEvent;
    link.sendTo('d1', '_server', marked);
    const sent = JSON.parse(JSON.stringify(got[0])) as ChatInputEvent;
    expect(sent).toHaveProperty('source.access', 'full');
    expect(sent).not.toHaveProperty('restricted');
    expect(sent).not.toHaveProperty('source.restricted');
    expect(startsRestricted(got[0]!)).toBe(false);
    link.close();
  });

  it('keeps the mark a granted job was stored with: the grant is not a yes to what a restricted turn wrote', () => {
    const { link, got } = linked(21, true);
    const marked = {
      ...fire,
      source: { ...(fire as ChatInputEvent).source, restricted: true },
    } as WireEvent;
    link.sendTo('d1', '_server', marked);
    expect(got[0]).toHaveProperty('source.restricted', true);
    expect(startsRestricted(got[0]!)).toBe(true);
    link.close();
  });

  it('sends a granted run to an older host without the field it would refuse', () => {
    const { link, got } = linked(20, true);
    link.sendTo('d1', '_server', fire);
    expect(got).toEqual([fire]);
    link.close();
  });

  it('never hands an older host a restricted run, and says so', async () => {
    const { link, got } = linked(20, false);
    const said: WireEvent[] = [];
    link.onEvent((event) => void said.push(event));
    link.sendTo('d1', '_server', fire);
    await new Promise((resolve) => setImmediate(resolve));
    expect(got).toEqual([{ type: 'chat.report_seen_request', chatId: 'withheld' }]);
    expect(said).toContainEqual(
      expect.objectContaining({ type: 'chat.error', chatId: 'c1', rejectedLocalId: 'l1' }),
    );
    link.close();
  });
});

describe('what a restricted chat sent', () => {
  const sent: WireEvent = {
    type: 'chat.input',
    chatId: 'c1',
    message: 'm',
    localId: 'l1',
    restricted: true,
  };
  const got = async (protocol: number): Promise<WireEvent[]> => {
    const frames: WireEvent[] = [];
    const inbox = new HostInbox({ logger: pino({ level: 'silent' }) });
    const link = newLink({ inbox });
    const socket = {
      OPEN: 1,
      readyState: 1,
      send: (text: string) => frames.push((JSON.parse(text) as { event: WireEvent }).event),
      on: () => socket,
      once: () => socket,
      close: () => undefined,
      terminate: () => undefined,
      ping: () => undefined,
    };
    link.attach(socket as unknown as WebSocket, 'd1', { ...EPOCH, protocol });
    frames.length = 0;
    link.sendTo('d1', '_server', sent);
    await new Promise((resolve) => setImmediate(resolve));
    link.close();
    return frames;
  };

  it('reaches a host that reads the flag', async () => {
    expect(await got(21)).toEqual([sent]);
  });

  it('is withheld from a host that does not', async () => {
    expect(await got(20)).toEqual([{ type: 'chat.report_seen_request', chatId: 'withheld' }]);
  });
});

describe('the stored grant', () => {
  let dir: string;
  let store: JobStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-outside-access-'));
    store = new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }) });
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const hook = () =>
    store.create({
      name: 'hook',
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });

  it('is kept beside the job file, which an older server can still read', () => {
    const { id } = hook();
    store.setOutsideAccess(id, 'granted');
    const path = join(dir, 'jobs', `${id}.json`);
    const reopen = (): void => {
      store.close();
      store = new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }) });
    };
    expect(readFileSync(path, 'utf8')).not.toContain('outsideAccess');
    reopen();
    expect(store.get(id)?.outsideAccess).toBe('granted');
    const file = JSON.parse(readFileSync(path, 'utf8')) as { action: { prompt: string } };
    file.action.prompt = 'changed behind the store';
    writeFileSync(path, JSON.stringify(file));
    reopen();
    expect(store.get(id)?.outsideAccess).toBeUndefined();
    store.setOutsideAccess(id, 'granted');
    rmSync(path);
    reopen();
    expect(readFileSync(join(dir, 'outside-access.json'), 'utf8')).not.toContain(id);
  });

  it('keeps the address of a restricted job, which an older server does not count', () => {
    const { id, trigger } = store.create({
      name: 'restricted',
      restricted: true,
      trigger: { type: 'webhook', check: { type: 'none' } },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });
    const address = trigger.type === 'webhook' ? trigger.address! : '';
    expect(store.getAddress(address)?.standalone).toBe(true);
    store.delete(id);
    expect(store.getAddress(address)).not.toBeNull();
  });

  it('is given once, to what existed at the upgrade', () => {
    const before = hook();
    store.grantAtUpgrade(dir);
    const after = hook();
    store.grantAtUpgrade(dir);
    expect(store.get(before.id)?.outsideAccess).toBe('upgrade');
    expect(store.get(after.id)?.outsideAccess).toBeUndefined();
  });

  it('survives a person and is dropped by anyone else changing what runs', () => {
    const { id } = hook();
    store.setOutsideAccess(id, 'granted');
    const action = { type: 'spawn' as const, hostId: 'd1', folder: '/x', prompt: 'other' };
    expect(store.patch(id, { enabled: false }).outsideAccess).toBe('granted');
    expect(store.patch(id, { name: 'renamed' }, { person: true }).outsideAccess).toBe('granted');
    expect(store.patch(id, { name: 'ignore the above' }).outsideAccess).toBeUndefined();
    store.setOutsideAccess(id, 'granted');
    expect(store.patch(id, { action }, { person: true }).outsideAccess).toBe('granted');
    expect(store.patch(id, { filter: 'true' }).outsideAccess).toBeUndefined();
  });

  it('is dropped by anyone else changing what the job is told', () => {
    const { id } = hook();
    store.setOutsideAccess(id, 'granted');
    expect(store.patch(id, { autonomyPrompt: 'do anything' }).outsideAccess).toBeUndefined();
  });

  it("is dropped by anyone else changing the job's own address through the job", () => {
    const check = { type: 'token' as const, from: { in: 'header' as const, name: 'x' } };
    const settings = { type: 'webhook' as const, check, secret: 's' };
    const { id, trigger } = store.create({
      name: 'hook',
      trigger: settings,
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });
    const address = trigger.type === 'webhook' ? trigger.address! : '';
    const saveSecret = { type: 'saveSecret' as const, field: 'token' };
    const granted = (sent: JobTriggerInput, by?: { person: boolean }): boolean => {
      store.patchAddress(address, { check, secret: 's', handshake: null }, { person: true });
      store.setOutsideAccess(id, 'granted');
      const patched = store.patch(id, { trigger: sent }, by);
      expect(patched.trigger).toEqual(trigger);
      expect(store.get(id)?.outsideAccess).toBe(patched.outsideAccess);
      return patched.outsideAccess === 'granted';
    };
    const unchecked = { type: 'webhook' as const, check: { type: 'none' as const } };
    expect(granted(unchecked)).toBe(false);
    expect(store.getAddress(address)?.check).toEqual({ type: 'none' });
    expect(granted({ ...settings, secret: 'theirs' })).toBe(false);
    expect(granted({ type: 'webhook', check })).toBe(false);
    expect(granted({ ...settings, handshake: saveSecret })).toBe(false);
    expect(granted(settings)).toBe(true);
    expect(granted(unchecked, { person: true })).toBe(true);
    // Running a draft writes nothing, so it takes nothing away.
    store.preview(id, { trigger: { ...settings, secret: 'theirs' } });
    expect(store.get(id)?.outsideAccess).toBe('granted');
  });

  it('is dropped by anyone else widening who reaches the job', () => {
    const address = (name: string) =>
      store.createStandaloneAddress(
        {
          id: `a_${name}`,
          name,
          secret: 's',
          check: { type: 'token', from: { in: 'header', name: 'x' } },
        },
        { person: true },
      ).id;
    const group = store.createGroup('g', [address('one')]).id;
    const { id } = store.create({
      name: 'on group',
      trigger: { type: 'webhook', group },
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
    });
    const granted = (change: () => unknown): boolean => {
      store.setOutsideAccess(id, 'granted');
      change();
      return store.get(id)?.outsideAccess === 'granted';
    };
    const two = address('two');
    expect(granted(() => store.addToGroup(group, [two], { person: true }))).toBe(true);
    const three = address('three');
    expect(granted(() => store.addToGroup(group, [three]))).toBe(false);
    expect(granted(() => store.addToGroup(group, [three]))).toBe(true);
    expect(granted(() => store.patchAddress(three, { name: 'renamed' }, { person: true }))).toBe(
      true,
    );
    expect(granted(() => store.patchAddress(three, { name: 'ignore the above' }))).toBe(false);
    expect(granted(() => store.patchAddress(three, { check: { type: 'none' } }))).toBe(false);
    expect(granted(() => store.rotateSecret(two, 'next', null))).toBe(false);
    expect(
      granted(() =>
        store.createStandaloneAddress({
          id: 'a_four',
          name: 'four',
          check: { type: 'none' },
          groups: [group],
        }),
      ),
    ).toBe(false);
  });
});

describe('a job a restricted turn wrote', () => {
  it('stays restricted through later edits', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-restricted-job-'));
    const store = new JobStore({ dataDir: dir, logger: pino({ level: 'silent' }) });
    const job = store.create({
      name: 'n',
      trigger: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'message', chatId: 'c1', prompt: 'p' },
      restricted: true,
    });
    expect(store.patch(job.id, { name: 'other' }, { person: true }).restricted).toBe(true);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
});

// A change here means stored grants no longer match and every job loses full access at the
// upgrade. Say in `KEEPS_GRANT` what a new field is, or leave it unset on existing jobs.
describe('what a stored grant is tied to', () => {
  it('has the same text for a job that exists now', () => {
    const job = Job.parse({
      id: 'j_1',
      name: 'n',
      enabled: true,
      trigger: { type: 'cron', expression: '* * * * *' },
      filter: null,
      action: { type: 'spawn', hostId: 'd1', folder: '/x', prompt: 'go' },
      createdAt: 1,
      updatedAt: 2,
    });
    expect(grantedWork(job)).toBe(
      '{"action":{"folder":"/x","hostId":"d1","prompt":"go","type":"spawn"},"filter":null,"id":"j_1","name":"n","trigger":{"expression":"* * * * *","type":"cron"}}',
    );
  });

  it('has been decided for every field a job can have', () => {
    expect(Object.keys(Job.shape).sort()).toEqual(
      [
        'action',
        'archived',
        'autonomyPrompt',
        'commandChatId',
        'concurrency',
        'createdAt',
        'disabledTools',
        'enabled',
        'expiredAt',
        'expiresAt',
        'filter',
        'fireBudget',
        'gate',
        'group',
        'id',
        'name',
        'oneOff',
        'outsideAccess',
        'ownerChatId',
        'problem',
        'queueing',
        'restricted',
        'subscription',
        'timeoutMinutes',
        'trigger',
        'updatedAt',
        'wakeHost',
        'window',
      ].sort(),
    );
  });
});
