import { describe, expect, it, vi } from 'vitest';
import type { Job, WebhookAddressView } from '@patch/wire/jobs';
import {
  blankAddress,
  blankDraft,
  chatModeOf,
  defaultCron,
  draftFromJob,
  duplicateDraft,
  followsDraft,
  parseDateRangeFromFilter,
  shortSchedule,
  withCheckType,
  withSecret,
  type AddressDraft,
  type AddressSettings,
  editableAddress,
  newDraft,
  randomSecret,
  saveJob,
  setFields,
  toBody,
  validateDraft,
  withAction,
  withActionKind,
  withChatMode,
  withCheck,
  withModel,
  withTriggerType,
  type JobDraft,
} from '../../src/index.js';
import { makeJob } from '../../src/testing/jobFixtures.js';

const spawn = { type: 'spawn', hostId: 'h1', folder: '/work', prompt: 'do it' } as const;
const where = { hostId: 'h9', folder: '/elsewhere' };

describe('setFields', () => {
  it('sets a field, and removes one given undefined', () => {
    expect(setFields({ a: 1, b: 2 }, { a: undefined, c: 3 })).toEqual({ b: 2, c: 3 });
  });
});

describe('the chat a job runs in', () => {
  it('reads the mode from the action', () => {
    expect(chatModeOf(spawn)).toBe('spawn');
    expect(chatModeOf({ type: 'continue', hostId: 'h', folder: '/f', key: 'k' })).toBe('item');
    expect(chatModeOf({ type: 'continue', hostId: 'h', folder: '/f' })).toBe('same');
    expect(chatModeOf({ type: 'message', chatId: 'c' })).toBe('existing');
  });

  it('moves between shapes keeping the prompt, and leaves a script alone', () => {
    const d = newDraft({ action: spawn });
    const existing = withChatMode(d, 'existing', where, '');
    expect(existing.action).toEqual({ type: 'message', chatId: '', prompt: 'do it' });
    expect(withChatMode(existing, 'item', where, 'k').action).toEqual({
      type: 'continue',
      hostId: 'h9',
      folder: '/elsewhere',
      prompt: 'do it',
      key: 'k',
    });
    const script = newDraft({
      action: { type: 'script', hostId: 'h', folder: '/f', command: 'x' },
    });
    expect(withChatMode(script, 'spawn', where, '')).toBe(script);
  });

  it('switches between a chat and a script, placing a message where it has no place', () => {
    const msg = newDraft({ action: { type: 'message', chatId: 'c' } });
    expect(withActionKind(msg, 'script', where).action).toEqual({
      type: 'script',
      ...where,
      command: '',
    });
    const asScript = withActionKind(newDraft({ action: spawn }), 'script', where);
    expect(asScript.action).toEqual({ type: 'script', hostId: 'h1', folder: '/work', command: '' });
    expect(withActionKind(asScript, 'script', where)).toBe(asScript);
    expect(withActionKind(asScript, 'chat', where).action).toEqual({
      type: 'spawn',
      hostId: 'h1',
      folder: '/work',
      prompt: '',
    });
    expect(withActionKind(msg, 'chat', where)).toBe(msg);
  });

  it('drops a permission mode the new model cannot run, and keeps one it can', () => {
    const auto = newDraft({ action: { ...spawn, permissionMode: 'auto' } });
    expect(withModel(auto, 'claude-haiku-4-5').action).not.toHaveProperty('permissionMode');
    const plan = newDraft({ action: { ...spawn, permissionMode: 'plan' } });
    expect(withModel(plan, 'claude-haiku-4-5').action).toMatchObject({ permissionMode: 'plan' });
    expect(withModel(plan, '').action).not.toHaveProperty('model');
    const msg = newDraft({ action: { type: 'message', chatId: 'c' } });
    expect(withModel(msg, 'x')).toBe(msg);
    expect(withAction(msg, { chatId: 'd' }).action).toEqual({ type: 'message', chatId: 'd' });
  });
});

describe('the trigger kind', () => {
  it('has a morning cron in the account zone, none for UTC or no zone', () => {
    expect(defaultCron('Europe/London')).toMatchObject({ timezone: 'Europe/London' });
    expect(defaultCron('UTC')).not.toHaveProperty('timezone');
    expect(defaultCron('')).not.toHaveProperty('timezone');
  });

  it('starts a blank draft on the given host and folder', () => {
    expect(blankDraft('UTC', where).action).toMatchObject(where);
    expect(blankDraft('UTC', null).action).toMatchObject({ hostId: '', folder: '' });
  });

  it('switches to a default trigger, and back to the stored one', () => {
    const job = makeJob({ id: 'j', trigger: { type: 'cron', expression: '0 7 * * 1' } });
    const draft = draftFromJob(job);
    expect(withTriggerType(draft, 'cron', 'UTC')).toBe(draft);
    const recurrence = withTriggerType(draft, 'recurrence', '');
    expect(recurrence.trigger).toMatchObject({ type: 'recurrence', timezone: 'UTC' });
    expect(withTriggerType(draft, 'recurrence', 'Europe/London').trigger).toMatchObject({
      timezone: 'Europe/London',
    });
    const hook = withTriggerType(recurrence, 'webhook', 'UTC');
    expect(hook.trigger).toEqual({ type: 'webhook', address: '' });
    expect(hook.address).toEqual(blankAddress());
    expect(withTriggerType(hook, 'follows', 'UTC').trigger).toEqual({ type: 'follows', jobId: '' });
    expect(withTriggerType(hook, 'cron', 'UTC').trigger).toEqual(job.trigger);
    const stored = draftFromJob(makeJob({ id: 'w', trigger: { type: 'webhook', address: 'a1' } }));
    expect(withTriggerType(withTriggerType(stored, 'cron', 'UTC'), 'webhook', 'UTC')).toMatchObject(
      {
        trigger: { address: 'a1' },
        address: null,
      },
    );
  });
});

describe('a webhook address', () => {
  const view: WebhookAddressView = {
    id: 'a1',
    name: 'Hook',
    preset: 'github',
    secret: 's',
    check: { type: 'none' },
    handshake: { type: 'saveSecret', field: 'token' },
    jobCount: 1,
  } as WebhookAddressView;

  it('opens an existing address for editing, and a bare one without optional fields', () => {
    expect(editableAddress(view)).toMatchObject({
      name: 'Hook',
      preset: 'github',
      secret: 's',
      from: view,
    });
    const bare = {
      id: 'a2',
      name: 'B',
      check: { type: 'none' },
      jobCount: 0,
    } as WebhookAddressView;
    expect(editableAddress(bare)).toEqual({ name: 'B', check: { type: 'none' }, from: bare });
  });

  it('changes the check without touching the sender', () => {
    expect(withCheck({ name: 'A', check: { type: 'none' } }, { type: 'none' })).toEqual({
      name: 'A',
      check: { type: 'none' },
    });
  });

  it('makes a secret of 48 hex characters', () => {
    expect(randomSecret()).toMatch(/^[0-9a-f]{48}$/);
  });

  it('sends a new address with every setting, and only what changed on an existing one', () => {
    const job = makeJob({ id: 'w', trigger: { type: 'webhook', address: '', path: '/p' } });
    const fresh: JobDraft = {
      ...draftFromJob(job),
      base: null,
      address: {
        ...blankAddress(),
        name: ' New ',
        secret: 'x',
        handshake: { type: 'saveSecret', field: 'token' },
        preset: 'github',
      },
    };
    expect(toBody(fresh)).toMatchObject({
      kind: 'create',
      body: {
        trigger: {
          addressName: 'New',
          secret: 'x',
          handshake: { type: 'saveSecret', field: 'token' },
          preset: 'github',
          path: '/p',
        },
      },
    });
    const stored = draftFromJob(makeJob({ id: 'w', trigger: { type: 'webhook', address: 'a1' } }));
    const edited = {
      ...stored,
      address: {
        ...editableAddress(view),
        name: 'Renamed',
        preset: undefined,
        secret: undefined,
        check: { type: 'token', from: { in: 'header', name: 'X' }, prefix: '' } as const,
        handshake: undefined,
      },
    };
    expect(toBody(edited)).toMatchObject({
      kind: 'patch',
      address: {
        id: 'a1',
        body: {
          name: 'Renamed',
          preset: null,
          secret: null,
          check: { type: 'token' },
          handshake: null,
        },
      },
    });
  });
});

describe('the body a save sends', () => {
  it('creates with every field the draft holds', () => {
    const body = toBody(
      newDraft({
        action: spawn,
        name: ' Job ',
        group: ' G ',
        gate: { hostId: 'h', folder: '/f', command: 'true' },
        window: { start: '09:00', end: '17:00', timezone: 'UTC' },
        timeoutMinutes: 30,
        queueing: { mode: 'queue' },
        oneOff: true,
        wakeHost: true,
        carry: { autonomyPrompt: 'p' },
      }),
    );
    expect(body).toMatchObject({
      kind: 'create',
      body: {
        name: 'Job',
        group: 'G',
        gate: { command: 'true' },
        window: { start: '09:00' },
        timeoutMinutes: 30,
        queueing: { mode: 'queue' },
        oneOff: true,
        wakeHost: true,
        autonomyPrompt: 'p',
      },
    });
    expect(toBody(newDraft({ action: spawn, concurrency: 2 }))).toMatchObject({
      body: { concurrency: 2 },
    });
  });

  it('patches only what differs from the stored job', () => {
    const job = makeJob({ id: 'j' });
    const d = draftFromJob(job);
    expect(toBody(d)).toEqual({ kind: 'patch', id: 'j', body: {} });
    const changed: JobDraft = {
      ...d,
      name: 'N',
      enabled: false,
      group: 'G',
      trigger: { type: 'cron', expression: '1 1 * * *' },
      action: { ...spawn, prompt: 'other' },
      gate: { hostId: 'h', folder: '/f', command: 'true' },
      window: { start: '09:00', end: '17:00', timezone: 'UTC' },
      timeoutMinutes: 5,
      queueing: { mode: 'queue' },
      oneOff: true,
      wakeHost: true,
    };
    expect(Object.keys((toBody(changed) as { body: object }).body).sort()).toEqual(
      [
        'action',
        'enabled',
        'gate',
        'group',
        'name',
        'oneOff',
        'queueing',
        'timeoutMinutes',
        'trigger',
        'wakeHost',
        'window',
      ].sort(),
    );
    expect(toBody({ ...d, concurrency: 3 })).toMatchObject({ body: { concurrency: 3 } });
  });

  it('saves the address first, then creates or patches the job', async () => {
    const calls: string[] = [];
    const api = {
      patchAddress: vi.fn(async () => void calls.push('address')),
      createJob: vi.fn(async () => (calls.push('create'), { id: 'new' })),
      patchJob: vi.fn(async () => (calls.push('patch'), { id: 'j' })),
    };
    await expect(saveJob(api, newDraft({ action: spawn, name: 'x' }))).resolves.toEqual({
      id: 'new',
    });
    const stored = draftFromJob(makeJob({ id: 'w', trigger: { type: 'webhook', address: 'a1' } }));
    const view = {
      id: 'a1',
      name: 'A',
      check: { type: 'none' },
      jobCount: 1,
    } as WebhookAddressView;
    await saveJob(api, { ...stored, address: { ...editableAddress(view), name: 'B' } });
    expect(calls).toEqual(['create', 'address', 'patch']);
  });
});

describe('what a draft refuses', () => {
  const problems = (d: JobDraft, jobs: Job[] = []) => validateDraft(d, jobs);
  const base = (over: Partial<JobDraft>) => newDraft({ action: spawn, name: 'n', ...over });

  it('places an issue the schema raises on its field, or on the form', () => {
    expect(problems(base({ name: '' })).name).toBe('Required');
    expect(
      problems(base({ trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'Nope/Zone' } })),
    ).toHaveProperty('schedule');
    expect(problems(base({ action: { ...spawn, prompt: '' } }))).toHaveProperty('instructions');
    expect(
      problems(base({ trigger: { type: 'cron', expression: '0 9 * * *', timezone: '+01:00' } })),
    ).toHaveProperty('schedule');
    expect(
      problems(base({ trigger: { type: 'cron', expression: '0 9 * * *', timezone: '' } })),
    ).toHaveProperty('schedule');
    expect(
      problems(base({ gate: { hostId: 'h', folder: '/f', command: 'x', timeoutMs: NaN } })),
    ).toHaveProperty('gate');
    expect(problems({ ...base({}), extra: 1 } as JobDraft & { extra: number })).toEqual({});
  });

  it('needs the secret of a checked address, and a name for it', () => {
    const hook = base({ trigger: { type: 'webhook', address: '' } });
    expect(problems(hook)).toHaveProperty('address');
    expect(
      problems({
        ...hook,
        address: {
          name: ' ',
          check: { type: 'token', from: { in: 'header', name: 'X' }, prefix: '' },
          from: null,
        },
      }),
    ).toHaveProperty('webhook');
  });

  it('finds a job that follows itself round again, and one that is not there', () => {
    const a = makeJob({ id: 'a', trigger: { type: 'follows', jobId: 'b' } });
    const b = makeJob({ id: 'b', trigger: { type: 'follows', jobId: 'a' } });
    const solo = makeJob({ id: 'c' });
    const own = draftFromJob(a);
    expect(problems(own, [a, b]).follows).toBe('This would loop back to itself');
    expect(problems(own, [a, solo]).follows).toBe('Job not found');
    expect(
      problems({ ...own, trigger: { type: 'follows', jobId: 'c' } }, [a, solo]).follows,
    ).toBeUndefined();
    const loose = base({ trigger: { type: 'follows', jobId: 'a' } });
    expect(problems(loose, [a, b]).follows).toBeUndefined();
  });
});

describe('the rest of the model', () => {
  it('copies a job that carries no autonomy prompt', () => {
    expect(duplicateDraft(makeJob({ id: 'j' })).carry).toEqual({});
  });

  it('puts a follow-up on its parent’s place, or nowhere when the parent is a message', () => {
    const msg = makeJob({ id: 'm', action: { type: 'message', chatId: 'c' } });
    expect(followsDraft(msg).action).toMatchObject({ hostId: '', folder: '' });
  });

  it('says when a schedule fires, with and without a zone', () => {
    const cron = { type: 'cron', expression: '0 7 * * 1' } as const;
    expect(shortSchedule(cron, 'UTC')).toBe('Mon 07:00');
    expect(shortSchedule(cron)).toMatch(/^Mon 07:00/);
    expect(shortSchedule({ type: 'follows', jobId: 'a', on: 'any' })).toBe('After a run');
    expect(
      shortSchedule(
        { type: 'recurrence', rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0', timezone: 'UTC' },
        'UTC',
      ),
    ).toMatch(/Mon/);
  });

  it('leaves a filter that nests groups as text', () => {
    expect(parseDateRangeFromFilter('now >= ')).toEqual({
      start: null,
      stop: null,
      remainder: 'now >= ',
    });
    const nested = 'a = 1 and ((b = 2 or c = 3) or d = 4)';
    expect(parseDateRangeFromFilter(nested).remainder).toBe(nested);
  });

  it('asks for the secret of a checked address unless the sender hands one over', () => {
    const token = { type: 'token', from: { in: 'header', name: 'X' }, prefix: '' } as const;
    const hook = newDraft({ action: spawn, name: 'n', trigger: { type: 'webhook', address: '' } });
    const withAddress = (a: Partial<AddressDraft>): JobDraft => ({
      ...hook,
      address: { name: 'A', check: token, from: null, ...a },
    });
    expect(
      validateDraft(withAddress({ handshake: { type: 'saveSecret', field: 'token' } }), []),
    ).not.toHaveProperty('webhook');
    expect(validateDraft(withAddress({ secret: 's' }), [])).not.toHaveProperty('webhook');
  });

  it('puts an issue it cannot place on the form', () => {
    expect(
      validateDraft(
        { ...newDraft({ action: spawn, name: 'n' }), enabled: 'yes' } as unknown as JobDraft,
        [],
      ),
    ).toHaveProperty('form');
  });

  it('sends nothing for an address opened but not changed, and keeps secrets through a check change', () => {
    const view = {
      id: 'a1',
      name: 'A',
      check: { type: 'none' },
      jobCount: 1,
    } as WebhookAddressView;
    const stored = draftFromJob(makeJob({ id: 'w', trigger: { type: 'webhook', address: 'a1' } }));
    expect(toBody({ ...stored, address: editableAddress(view) })).not.toHaveProperty('address');
    const base: AddressSettings = { name: 'A', check: { type: 'none' }, secret: 's' };
    expect(withCheckType(base, 'none')).toBe(base);
    expect(withCheckType(base, 'token')).toMatchObject({ secret: 's' });
    expect(withCheckType({ name: 'A', check: { type: 'none' } }, 'token')).not.toHaveProperty(
      'secret',
    );
    expect(
      withCheckType(
        { ...base, check: { type: 'token', from: { in: 'header', name: 'X' }, prefix: '' } },
        'none',
      ),
    ).not.toHaveProperty('secret');
    expect(withSecret(base, '')).not.toHaveProperty('secret');
    expect(withSecret(base, 'k')).toMatchObject({ secret: 'k' });
    const copy = { ...stored, base: null, address: { ...editableAddress(view), name: 'B' } };
    expect(toBody(copy)).toMatchObject({
      kind: 'create',
      address: { id: 'a1', body: { name: 'B' } },
    });
  });
});
