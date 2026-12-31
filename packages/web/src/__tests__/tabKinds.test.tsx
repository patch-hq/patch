import { describe, expect, it } from 'vitest';
import { KINDS, fieldNames, isRef, type Kind, type Ref } from '../model/types.js';
import { TAB_KINDS, parseUrl, pathOf } from '../layout/tabKinds.js';

const samples: Ref[] = [
  { kind: 'chat', chatId: 'c1' },
  { kind: 'chat', chatId: 'a b/c?d' },
  { kind: 'newChat' },
  { kind: 'newChat', draft: 'd1', folder: '/a b', host: 'h', model: 'm' },
  { kind: 'newChat', text: 'a & b?\n\n50% + é #1' },
  { kind: 'terminal', chatId: 'c1' },
  { kind: 'browser', chatId: 'c1' },
  { kind: 'jobs' },
  { kind: 'job', jobId: 'j1' },
  { kind: 'job', jobId: 'new' },
  { kind: 'jobRuns', jobId: 'j 1' },
  { kind: 'jobRuns', jobId: 'j1', run: '42' },
  { kind: 'jobPrompt', jobId: 'new' },
  { kind: 'jobSequence', head: 'h/1' },
  { kind: 'webhook', addressId: 'a_1' },
  { kind: 'webhookGroup', groupId: 'g_1' },
  { kind: 'settings' },
  { kind: 'settings', page: 'providers' },
  { kind: 'pads' },
  { kind: 'pad', padId: 'p1' },
  { kind: 'newPad' },
  { kind: 'newPad', chatId: 'c1' },
  { kind: 'artifacts' },
  { kind: 'artifacts', tab: 'templates' },
  { kind: 'template', templateId: 't1' },
  { kind: 'inbox' },
  { kind: 'artifact', chatId: 'c1', artifactId: 'art 1' },
  { kind: 'view', chatId: 'c1', viewId: 'v 1' },
  { kind: 'lifecycle', section: 'archived' },
  { kind: 'lifecycle', section: 'snoozed', folder: '/p/a', host: 'h1' },
  { kind: 'file', hostId: 'h1', path: '/a b/c.md' },
  { kind: 'file', hostId: 'h1', path: '/x.ts', line: '12' },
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
    ['/new-chat', { kind: 'newChat' }],
    ['/new-chat?text=one%0Atwo', { kind: 'newChat', text: 'one\ntwo' }],
    ['/jobs', { kind: 'jobs' }],
    ['/jobs/new', { kind: 'job', jobId: 'new' }],
    ['/jobs/j7', { kind: 'job', jobId: 'j7' }],
    ['/jobs/j7/runs?run=9', { kind: 'jobRuns', jobId: 'j7', run: '9' }],
    ['/jobs/j7/prompt', { kind: 'jobPrompt', jobId: 'j7' }],
    ['/jobs/sequence/h1', { kind: 'jobSequence', head: 'h1' }],
    ['/jobs/webhooks/a_1', { kind: 'webhook', addressId: 'a_1' }],
    ['/jobs/webhooks/group/g_1', { kind: 'webhookGroup', groupId: 'g_1' }],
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
    ['/triage', { kind: 'inbox' }],
    ['/waiting', { kind: 'inbox' }],
    ['/inbox', { kind: 'inbox' }],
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
    expect(fieldNames('newChat')).toEqual(['draft', 'folder', 'host', 'model', 'text']);
  });

  it.each([
    [{ kind: 'chat' }, false],
    [{ kind: 'chat', chatId: 1 }, false],
    [{ kind: 'bogus' }, false],
    [{ kind: 'newChat' }, true],
    [{ kind: 'newChat', draft: 3 }, false],
    [{ kind: 'terminal' }, false],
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
    [{ kind: 'job', jobId: 'new' }, 'New job'],
    [{ kind: 'job', jobId: 'j' }, 'Job'],
    [{ kind: 'lifecycle', section: 'archived' }, 'Archived'],
  ] as [Ref, string][])('%j is %s', (ref, title) => {
    expect((TAB_KINDS[ref.kind] as { title(r: Ref, c: typeof ctx): string }).title(ref, ctx)).toBe(
      title,
    );
  });
});
