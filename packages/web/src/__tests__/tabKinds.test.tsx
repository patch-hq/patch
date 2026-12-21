import { describe, expect, it } from 'vitest';
import { KINDS, fieldNames, isRef, type Kind, type Ref } from '../model/types.js';
import { TAB_KINDS, parseUrl, pathOf } from '../layout/tabKinds.js';

const samples: Ref[] = [
  { kind: 'chat', chatId: 'c1' },
  { kind: 'chat', chatId: 'a b/c?d' },
  { kind: 'newChat' },
  { kind: 'newChat', draft: 'd1', folder: '/a b', host: 'h', model: 'm' },
  { kind: 'terminal', chatId: 'c1' },
  { kind: 'browser', chatId: 'c1' },
  { kind: 'file', chatId: 'c1', path: '/repo/src/a b.ts' },
  { kind: 'files', chatId: 'c1' },
  { kind: 'hostFiles' },
  { kind: 'jobs' },
  { kind: 'job', jobId: 'j1' },
  { kind: 'job', jobId: 'new' },
  { kind: 'jobRuns', jobId: 'j 1' },
  { kind: 'jobRuns', jobId: 'j1', run: '42' },
  { kind: 'jobPrompt', jobId: 'new' },
  { kind: 'jobSequence', head: 'h/1' },
  { kind: 'webhook', addressId: 'a_1' },
  { kind: 'webhookGroup', groupId: 'g_1' },
  { kind: 'webhookAccess' },
  { kind: 'settings' },
  { kind: 'settings', page: 'providers' },
  { kind: 'pads' },
  { kind: 'pad', padId: 'p1' },
  { kind: 'newPad' },
  { kind: 'newPad', chatId: 'c1' },
  { kind: 'triage' },
  { kind: 'inbox' },
  { kind: 'waiting' },
  { kind: 'artifact', chatId: 'c1', artifactId: 'art 1' },
  { kind: 'view', chatId: 'c1', viewId: 'v 1' },
  { kind: 'lifecycle', section: 'archived' },
  { kind: 'lifecycle', section: 'snoozed', folder: '/p/a', host: 'h1' },
  { kind: 'web', url: 'https://example.com/a?b=1&c=d#e' },
];

describe('URL round trip', () => {
  it('samples cover every kind', () => {
    expect(new Set(samples.map((r) => r.kind))).toEqual(new Set(Object.keys(KINDS)));
  });

  it.each(samples)('parse(path(ref)) returns %j', (ref) => {
    expect(parseUrl(pathOf(ref))).toEqual(ref);
  });

  it('every kind has behaviour and every sample is a valid ref', () => {
    expect(Object.keys(TAB_KINDS).sort()).toEqual((Object.keys(KINDS) as Kind[]).sort());
    for (const r of samples) expect(isRef(r)).toBe(true);
  });
});

describe('addresses that already exist keep working', () => {
  it.each([
    ['/chats/abc', { kind: 'chat', chatId: 'abc' }],
    ['/chats/abc?seq=4', { kind: 'chat', chatId: 'abc' }],
    ['/chats/new', { kind: 'newChat' }],
    ['/chats/new?draft=d9', { kind: 'newChat', draft: 'd9' }],
    ['/jobs', { kind: 'jobs' }],
    ['/jobs/new', { kind: 'job', jobId: 'new' }],
    ['/jobs/j7', { kind: 'job', jobId: 'j7' }],
    ['/jobs/j7/runs?run=9', { kind: 'jobRuns', jobId: 'j7', run: '9' }],
    ['/jobs/j7/prompt', { kind: 'jobPrompt', jobId: 'j7' }],
    ['/jobs/sequence/h1', { kind: 'jobSequence', head: 'h1' }],
    ['/jobs/webhooks/a_1', { kind: 'webhook', addressId: 'a_1' }],
    ['/jobs/webhooks/group/g_1', { kind: 'webhookGroup', groupId: 'g_1' }],
    ['/jobs/webhooks/access', { kind: 'webhookAccess' }],
    ['/settings', { kind: 'settings' }],
    ['/settings/usage', { kind: 'settings', page: 'providers' }],
    ['/settings/prompts', { kind: 'settings', page: 'prompts' }],
    [
      '/settings/prompts?prompt=goal.judge.core',
      { kind: 'settings', page: 'prompts', prompt: 'goal.judge.core' },
    ],
    ['/settings/no-such-page', { kind: 'settings' }],
    ['/pads', { kind: 'pads' }],
    ['/pads/new', { kind: 'newPad' }],
    ['/pads/p2', { kind: 'pad', padId: 'p2' }],
    ['/triage', { kind: 'triage' }],
    ['/inbox', { kind: 'inbox' }],
    ['/waiting', { kind: 'waiting' }],
    ['/lifecycle/hidden', { kind: 'lifecycle', section: 'hidden' }],
    [
      '/lifecycle/snoozed?folder=%2Fp%2Fa&host=h1',
      { kind: 'lifecycle', section: 'snoozed', folder: '/p/a', host: 'h1' },
    ],
  ])('%s', (url, ref) => {
    expect(parseUrl(url)).toEqual(ref);
  });

  it.each(['/', '/nope', '/chats', '/chats/a/b/c', '/jobs/a/b', '/lifecycle'])(
    '%s names nothing',
    (url) => {
      expect(parseUrl(url)).toBeNull();
    },
  );
});

describe('field lists drive the ref', () => {
  it('names fields without the optional marker', () => {
    expect(fieldNames('newChat')).toEqual(['draft', 'folder', 'host', 'model']);
  });

  it.each([
    [{ kind: 'chat' }, false],
    [{ kind: 'chat', chatId: 1 }, false],
    [{ kind: 'bogus' }, false],
    [{ kind: 'newChat' }, true],
    [{ kind: 'newChat', draft: 3 }, false],
    [{ kind: 'file', chatId: 'c' }, false],
    [null, false],
    ['chat', false],
  ])('isRef(%j) is %s', (v, ok) => {
    expect(isRef(v)).toBe(ok);
  });
});

describe('titles', () => {
  const ctx = { name: (r: Ref) => (r.kind === 'chat' ? 'Fix bug' : undefined) };
  it.each([
    [{ kind: 'chat', chatId: 'c' }, 'Fix bug'],
    [{ kind: 'terminal', chatId: 'c' }, 'Terminal · Fix bug'],
    [{ kind: 'files', chatId: 'c' }, 'Files · Fix bug'],
    [{ kind: 'file', chatId: 'c', path: '/a/b.ts' }, 'b.ts'],
    [{ kind: 'job', jobId: 'new' }, 'New job'],
    [{ kind: 'job', jobId: 'j' }, 'Job'],
    [{ kind: 'lifecycle', section: 'archived' }, 'Archived'],
  ] as [Ref, string][])('%j is %s', (ref, title) => {
    expect((TAB_KINDS[ref.kind] as { title(r: Ref, c: typeof ctx): string }).title(ref, ctx)).toBe(
      title,
    );
  });
});
