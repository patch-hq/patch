// Each upgrade step against the shape it was written for (spec/01 § Upgrades), and the list that runs them.

import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROMPT_CATALOGUE, PromptOverrides, SharedSettings } from '@patch/wire';
import { DEFAULT_AGENT_ACCESS } from '@patch/wire/access';
import { DEFAULT_JOB_AUTONOMY_PROMPT, Job, WebhookAddress } from '@patch/wire/jobs';
import { encrypt } from '../src/secrets-key/index.js';
import { openStore, type Store } from '../src/store.js';
import { upgradeDataFolder, type Upgrade } from '../src/upgrades/index.js';
import { OldChatLogs } from '../src/upgrades/old-chat-logs.js';
import { promptsIntoOverrides } from '../src/upgrades/prompts.js';
import { accessByGroup, deepInfraAsOneEngine, oldSwitchesInto } from '../src/upgrades/settings.js';
import { memoryKeyStore } from './helpers/key-store.js';

let dir: string;
let account: string;
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn() };
const logger = { ...log, child: () => logger } as never;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'patch-upgrades-'));
  account = join(dir, 'accounts', 'a1');
  vi.clearAllMocks();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (path: string, value: unknown): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
};
const get = (path: string): Record<string, unknown> => JSON.parse(readFileSync(path, 'utf8'));
const jsonl = (lines: unknown[]): string => lines.map((l) => `${JSON.stringify(l)}\n`).join('');

/** A folder in the per-account layout, which is where the November releases left one. */
const november = (): void => {
  put(join(dir, 'registry.json'), {
    version: 1,
    account: { accountId: 'acc' },
    surfaces: [],
    daemonKeys: [],
  });
  put(join(dir, 'accounts.json'), { version: 1, accounts: [{ folder: 'a1', accountId: 'acc' }] });
  mkdirSync(account, { recursive: true });
};
const upgrade = (upgrades?: readonly Upgrade[]) =>
  upgradeDataFolder(dir, logger, {
    keyStore: () => memoryKeyStore(account),
    ...(upgrades ? { upgrades } : {}),
  });

describe('the list', () => {
  const step = (name: string, run: () => void = () => undefined): Upgrade => ({ name, run });
  const done = () => get(join(dir, 'upgrades.json'))['done'];

  it('runs in order what the folder has not had, once', async () => {
    november();
    const ran: string[] = [];
    const [a, b, c] = ['a', 'b', 'c'].map((n) => step(n, () => void ran.push(n))) as Upgrade[];
    await upgrade([a!, b!]);
    await upgrade([a!, b!, c!]);
    await upgrade([a!, b!, c!]);
    expect(ran).toEqual(['a', 'b', 'c']);
    expect(done()).toBe(3);
  });

  it('a new folder has nothing to bring up to date', async () => {
    const run = vi.fn();
    await upgrade([step('a', run)]);
    expect(run).not.toHaveBeenCalled();
    expect(done()).toBe(1);
  });

  it('one that fails is said, holds back those after it, and is tried on the next start', async () => {
    november();
    const after = vi.fn();
    const run = vi.fn().mockImplementationOnce(() => {
      throw new Error('no space');
    });
    const list = [step('a'), step('b', run), step('c', after)];
    await upgrade(list);
    expect(done()).toBe(1);
    expect(after).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledOnce();
    await upgrade(list);
    expect(done()).toBe(3);
    expect(after).toHaveBeenCalledOnce();
  });

  it('a folder a newer version has had goes on as it is', async () => {
    november();
    put(join(dir, 'upgrades.json'), { done: 9 });
    await upgrade([step('a', () => expect.fail())]);
    expect(done()).toBe(9);
  });

  it('every step leaves a folder already in the current shapes as it was', async () => {
    november();
    await upgrade();
    const files = () =>
      (readdirSync(dir, { recursive: true }) as string[])
        .filter((f) => /\.json$/.test(f))
        .map((f) => [f, readFileSync(join(dir, f), 'utf8')]);
    const settled = files();
    rmSync(join(dir, 'upgrades.json'));
    await upgrade();
    expect(files()).toEqual(settled);
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe('the account folder', () => {
  it('moves the account files of a flat folder in, and leaves the server its own', async () => {
    put(join(dir, 'registry.json'), {
      version: 1,
      account: { accountId: 'acc' },
      surfaces: [],
      daemonKeys: [],
    });
    put(join(dir, 'settings.json'), { experimentalTerminal: true });
    put(join(dir, 'jobs', 'j.json'), { id: 'j' });
    await upgrade();
    const [{ folder, accountId }] = get(join(dir, 'accounts.json'))['accounts'] as [
      { folder: string; accountId: string },
    ];
    expect(accountId).toBe('acc');
    expect(get(join(dir, 'accounts', folder, 'settings.json'))['experimentalTerminal']).toBe(true);
    expect(existsSync(join(dir, 'accounts', folder, 'jobs', 'j.json'))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual([
      'accounts',
      'accounts.json',
      'registry.json',
      'upgrades.json',
    ]);
  });

  it('carries on into the same folder after a stop part way, and clears the links left behind', async () => {
    put(join(dir, 'registry.json'), {
      version: 1,
      account: null,
      surfaces: [],
      daemonKeys: [],
    });
    put(join(dir, 'account-migration.json'), { folder: 'a1', entries: [], phase: 'move' });
    put(join(account, 'settings.json'), { a: 1 });
    symlinkSync('accounts/a1/settings.json', join(dir, 'settings.json'));
    put(join(dir, 'pads', 'p.json'), {});
    await upgrade();
    expect(get(join(dir, 'accounts.json'))['accounts']).toEqual([
      { folder: 'a1', accountId: null },
    ]);
    expect(existsSync(join(account, 'pads', 'p.json'))).toBe(true);
    expect(existsSync(join(dir, 'settings.json'))).toBe(false);
    expect(existsSync(join(dir, 'account-migration.json'))).toBe(false);
  });
});

describe('records from before hosts were called hosts', () => {
  it('are renamed wherever they are saved', async () => {
    november();
    put(join(dir, 'registry.json'), {
      version: 1,
      account: { accountId: 'acc' },
      surfaces: [],
      daemonKeys: [{ daemonId: 'd1', publicKey: 'k', issuedAt: 1 }],
      pushTokens: [{ surfaceId: 's', token: 't', registeredAt: 1 }],
    });
    put(join(account, 'pending', 'f.json'), { daemonId: 'd1', event: { daemonId: 'd1' } });
    await upgrade();
    const registry = get(join(dir, 'registry.json'));
    expect(registry['daemonKeys']).toEqual([{ hostId: 'd1', publicKey: 'k', issuedAt: 1 }]);
    expect(registry['pushTokens']).toEqual([
      { accountId: 'acc', surfaceId: 's', token: 't', registeredAt: 1 },
    ]);
    expect(get(join(account, 'pending', 'f.json'))).toEqual({
      hostId: 'd1',
      event: { hostId: 'd1' },
    });
  });
});

describe('the secrets key', () => {
  const key = randomBytes(32);
  const file = () => join(account, 'secrets.key');
  beforeEach(() => {
    november();
    put(file(), key.toString('base64'));
    put(join(account, 'secrets.json'), encrypt(key, '{}'));
  });

  it('moves into the key store and out of the folder', async () => {
    await upgrade();
    expect(memoryKeyStore(account).get()).toEqual(key);
    expect(existsSync(file())).toBe(false);
  });

  it('is left alone when the account already has a newer one', async () => {
    const newer = randomBytes(32);
    memoryKeyStore(account).set(newer);
    await upgrade();
    expect(memoryKeyStore(account).get()).toEqual(newer);
    expect(existsSync(file())).toBe(true);
  });

  it('is not stored when it does not open the secrets', async () => {
    put(join(account, 'secrets.json'), encrypt(randomBytes(32), '{}'));
    await upgrade();
    expect(memoryKeyStore(account).get()).toBeUndefined();
    expect(existsSync(file())).toBe(true);
    expect(get(join(dir, 'upgrades.json'))['done']).toBeGreaterThan(3);
  });
});

describe('jobs', () => {
  const job = (id: string, over: object) => ({
    id,
    name: `Job ${id}`,
    enabled: true,
    trigger: { type: 'webhook', scheme: 'none' },
    filter: null,
    action: { type: 'spawn', hostId: 'h1', folder: '/f', prompt: 'Do it' },
    createdAt: 1,
    updatedAt: 1,
    ...over,
  });
  const jobFile = (id: string) => join(account, 'jobs', `${id}.json`);
  const addressFile = (id: string) => join(account, 'addresses', `${id}.json`);
  const upgraded = async (...jobs: { id: string }[]) => {
    november();
    for (const j of jobs) put(jobFile(j.id), j);
    await upgrade();
    return jobs.map(({ id }) => Job.parse(get(jobFile(id))));
  };

  it.each(['none', 'bearer', 'hmac-sha256', 'github', 'stripe'])(
    'a %s webhook keeps its URL, and its check and secret go to the address',
    async (scheme) => {
      const [read] = await upgraded(
        job('j1', { trigger: { type: 'webhook', scheme, secret: 'shh', path: 'x' } }),
      );
      expect(read!.trigger).toEqual({ type: 'webhook', address: 'j1', path: 'x' });
      const address = WebhookAddress.parse(get(addressFile('j1')));
      expect(address).toMatchObject({ id: 'j1', name: 'Job j1', secret: 'shh' });
    },
  );

  it('Todoist jobs share their address, and one with another secret keeps its own', async () => {
    const read = await upgraded(
      job('j1', { trigger: { type: 'webhook', scheme: 'todoist', secret: 'one' } }),
      job('j2', { trigger: { type: 'webhook', scheme: 'todoist', secret: 'one' } }),
      job('j3', { trigger: { type: 'webhook', scheme: 'todoist', secret: 'two' } }),
      job('j4', { trigger: { type: 'todoist', clientSecret: 'one' } }),
    );
    expect(read.map((j) => (j.trigger as { address: string }).address)).toEqual([
      'todoist',
      'todoist',
      'j3',
      'todoist',
    ]);
    expect(WebhookAddress.parse(get(addressFile('todoist'))).secret).toBe('one');
  });

  it('a GitHub job reads the headers in place of what was put in its payload', async () => {
    const [read] = await upgraded(
      job('j1', {
        trigger: { type: 'webhook', scheme: 'github', secret: 's' },
        filter: 'github.event = "push"',
        action: {
          type: 'spawn',
          hostId: 'h1',
          folder: '/f',
          prompt: 'On {{github.event}} of github.event',
        },
      }),
    );
    expect(read!.filter).toBe('headers."x-github-event" = "push"');
    expect((read!.action as { prompt: string }).prompt).toBe(
      'On {{headers.x-github-event}} of github.event',
    );
  });

  it("a job on another job's webhook is switched off and says why", async () => {
    const [read] = await upgraded(job('j1', { trigger: { type: 'tap', jobId: 'j0' } }));
    expect(read).toMatchObject({ enabled: false, trigger: { type: 'webhook', address: 'j1' } });
    expect((read as { problem?: string }).problem).toMatch(/no longer supports/);
  });

  it('a goal written as a line becomes a goal', async () => {
    const [read] = await upgraded(
      job('j1', {
        trigger: { type: 'cron', expression: '0 9 * * *', timezone: 'UTC' },
        action: { type: 'spawn', hostId: 'h1', folder: '/f', prompt: 'Do it', goal: 'All green' },
      }),
    );
    expect((read!.action as { goals: { goals: object[] } }).goals.goals).toMatchObject([
      { title: 'All green', items: [] },
    ]);
  });

  it('what a chat waited for becomes a subscription, and the job goes', async () => {
    november();
    put(jobFile('j1'), job('j1', { ownerChatId: 'c1', filter: 'x', expiresAt: 9 }));
    await upgrade();
    expect(existsSync(jobFile('j1'))).toBe(false);
    expect(get(join(account, 'subscriptions', 'j1.json'))).toEqual({
      id: 'j1',
      chatId: 'c1',
      address: 'j1',
      filter: 'x',
      line: 'Job j1',
      expiresAt: 9,
      createdAt: 1,
    });
  });

  it('a file that is not JSON is left, and the jobs beside it go on', async () => {
    november();
    put(jobFile('bad'), '{half');
    put(jobFile('j1'), job('j1', {}));
    await upgrade();
    expect(readFileSync(jobFile('bad'), 'utf8')).toBe('{half');
    expect(Job.parse(get(jobFile('j1'))).trigger).toEqual({ type: 'webhook', address: 'j1' });
  });
});

describe('settings', () => {
  const into = (change: (raw: Record<string, unknown>) => unknown, raw: Record<string, unknown>) =>
    (change(raw) as Record<string, unknown> | undefined) ?? raw;

  it('each retired switch sets what replaced it', () => {
    const read = into(oldSwitchesInto, {
      titleGenerationEnabled: false,
      sweepEnabled: true,
      sweepIntervalMinutes: 30,
      autoResumeRateLimit: false,
      experimentalFeatures: true,
      experimentalCalls: false,
      localModelBaseUrl: 'http://127.0.0.1:1234',
      speechBackend: 'local',
    });
    expect(
      SharedSettings.partial()
        .strict()
        .parse({ ...read, voiceConfig: undefined }),
    ).toEqual({
      autoJobs: { title: false, toolRunLabels: true, sendBackSummary: false },
      managerWake: 'batched',
      managerWakeIntervalMinutes: 30,
      limitBehaviour: 'switch_provider',
      modelEndpoints: [
        { id: 'local', label: 'Local model', api: 'openai', baseUrl: 'http://127.0.0.1:1234' },
      ],
      ...Object.fromEntries(
        Object.keys(read)
          .filter((k) => k.startsWith('experimental'))
          .map((k) => [k, k !== 'experimentalCalls']),
      ),
    });
    expect(read['voiceConfig']).toEqual({ speechToText: 'whisper' });
  });

  it('what replaced a switch is left when it is set already', () => {
    const set = { managerWake: 'off', limitBehaviour: 'resume_at_reset' };
    expect(
      into(oldSwitchesInto, { ...set, sweepEnabled: true, autoResumeRateLimit: true }),
    ).toEqual(set);
  });

  it('an edited prompt becomes an override, and a default no release changed since does not', () => {
    const read = into((raw) => promptsIntoOverrides(raw, 5), {
      jobAutonomyPrompt: DEFAULT_JOB_AUTONOMY_PROMPT,
      meetingNowPrompt: 'Mine',
      harnessSystemPrompt: '',
      harnessToolsPrompt: '',
      toolPromptOverrides: { patch_view: 'Look' },
    });
    expect(Object.keys(read)).toEqual(['promptOverrides']);
    const overrides = PromptOverrides.parse(read['promptOverrides']);
    expect(Object.fromEntries(Object.entries(overrides).map(([id, o]) => [id, o.text]))).toEqual({
      'meeting.now': 'Mine',
      'agent.tools-guidance': '',
      'tool.patch_view': 'Look',
    });
    expect(PROMPT_CATALOGUE.has('meeting.now')).toBe(true);
  });

  it('a prompt edited since keeps its later text', () => {
    const later = { text: 'Later', baseHash: 'h', editedAt: 1 };
    const read = into((raw) => promptsIntoOverrides(raw, 5), {
      meetingNowPrompt: 'Mine',
      promptOverrides: { 'meeting.now': later },
    });
    expect(read['promptOverrides']).toEqual({ 'meeting.now': later });
  });

  it('access is never wider than the switch it came from', () => {
    expect(into(accessByGroup, { sensitiveActions: 'always' })['agentAccess']).toEqual({
      ...DEFAULT_AGENT_ACCESS,
      patch: 'allow',
    });
    expect(into(accessByGroup, { sensitiveActions: 'off' })).toEqual({
      sensitiveActions: 'off',
      agentAccess: { ...DEFAULT_AGENT_ACCESS, patch: 'off', accounts: 'off' },
    });
    expect(into(accessByGroup, { permissionModeDefault: 'auto' })['permissionModes']).toEqual({
      claude: 'auto',
      codex: 'default',
      acp: 'default',
    });
  });

  it('the allowances the levels replaced go', async () => {
    november();
    put(join(account, 'always-allowed.json'), {});
    await upgrade();
    expect(existsSync(join(account, 'always-allowed.json'))).toBe(false);
  });
});

describe('DeepInfra', () => {
  it('turns the chosen per-model engine into DeepInfra with that model and its voice', () => {
    expect(
      deepInfraAsOneEngine({
        ttsBackend: 'deepinfra-orpheus',
        deepinfraOrpheusVoice: 'tara',
        deepinfraKokoroVoice: 'af_heart',
        other: 1,
      }),
    ).toEqual({
      ttsBackend: 'deepinfra',
      deepinfraModel: 'canopylabs/orpheus-3b-0.1-ft',
      deepinfraVoice: 'tara',
      other: 1,
    });
  });

  it('moves the Local voice agent onto DeepInfra and the account takes its model', () => {
    const migrated = deepInfraAsOneEngine({
      voiceAgent: {
        setups: { local: { tts: { backend: 'deepinfra-kokoro', voice: 'af_heart' }, sound: {} } },
      },
    }) as Record<string, unknown>;
    expect(migrated.deepinfraModel).toBe('hexgrad/Kokoro-82M');
    expect(migrated.voiceAgent).toEqual({
      setups: { local: { tts: { backend: 'deepinfra', voice: 'af_heart' }, sound: {} } },
    });
  });

  it('moves a direct call onto DeepInfra with the model, keeping its voice', () => {
    expect(
      deepInfraAsOneEngine({
        directCall: {
          stt: { engine: 'device' },
          tts: { engine: 'deepinfra-kokoro', voice: 'af_heart' },
        },
      }),
    ).toEqual({
      deepinfraModel: 'hexgrad/Kokoro-82M',
      directCall: {
        stt: { engine: 'device' },
        tts: { engine: 'deepinfra', model: 'hexgrad/Kokoro-82M', voice: 'af_heart' },
      },
    });
  });

  it('leaves settings that never used DeepInfra as they were', () => {
    const settings = { ttsBackend: 'cartesia', cartesiaVoice: 'x' };
    expect(deepInfraAsOneEngine(settings)).toEqual(settings);
  });
});

describe('chats', () => {
  const chat = (chatId: string, over: object = {}) => ({
    chatId,
    hostId: 'h1',
    name: `Chat ${chatId}`,
    folder: '/f',
    status: 'active',
    lastUpdated: 10,
    lastUserActivity: 10,
    snoozedUntil: null,
    messageCount: 2,
    ...over,
  });
  const message = (chatId: string, seq: number, content: string) => ({
    type: 'chat.message',
    chatId,
    messageId: `${chatId}-${seq}`,
    role: 'user',
    content,
    createdAt: seq,
    seq,
  });
  const logFile = (chatId: string) => join(account, 'chat-logs', `${chatId}.jsonl`);

  const withStore = async <T>(use: (store: Store) => Promise<T>): Promise<T> => {
    const store = await openStore({ accountDir: account, logger, readers: 1 });
    try {
      return await use(store);
    } finally {
      await store.close();
    }
  };
  const takeIn = (store: Store) => new OldChatLogs(store, account, logger).takeIn();
  const texts = async (store: Store, chatId: string) =>
    (await store.records.page(chatId, { limit: 50 } as never)).entries.map(
      (e) => (e as { content?: string }).content,
    );

  it('the list goes into the database, without the chats that had gone', async () => {
    november();
    put(
      join(account, 'chat-index.jsonl'),
      jsonl([
        { c: chat('c1', { name: 'Old name' }) },
        { c: chat('c2') },
        { f: ['c1', {}] },
        { c: chat('c1') },
        { x: 'c2' },
      ]) + '{"c": {"chatId": "half',
    );
    await upgrade();
    await withStore(async ({ roster }) => {
      expect(await roster.get('c1')).toMatchObject({ name: 'Chat c1', activeBranchId: 'c1-b0' });
      expect(await roster.get('c2')).toBeUndefined();
    });
  });

  it('the list from before the index goes in too', async () => {
    november();
    const { hostId, ...old } = chat('c1');
    put(join(account, 'chat-registry.json'), { chats: [{ ...old, daemonId: hostId }] });
    await upgrade();
    await withStore(async ({ roster }) => {
      expect(await roster.get('c1')).toMatchObject({ hostId: 'h1' });
    });
  });

  it('a chat the database has already is not put back to how it was', async () => {
    november();
    await withStore(({ roster }) =>
      roster.upsert(chat('c1', { name: 'Renamed since', status: 'deleted' }) as never),
    );
    put(join(account, 'chat-index.jsonl'), jsonl([{ c: chat('c1') }]));
    await upgrade();
    await withStore(async ({ roster }) => {
      expect(await roster.get('c1')).toMatchObject({ name: 'Renamed since', status: 'deleted' });
    });
  });

  it('histories go in with a later line in place of an earlier, and each file is moved aside', async () => {
    november();
    put(
      logFile('c1'),
      jsonl([message('c1', 0, 'one'), message('c1', 1, 'draft'), message('c1', 1, 'two')]) + '{"ha',
    );
    await withStore(async (store) => {
      await takeIn(store);
      expect(await texts(store, 'c1')).toEqual(['one', 'two']);
    });
    expect(existsSync(logFile('c1'))).toBe(false);
    expect(existsSync(join(account, 'chat-logs', 'taken-in', 'c1.jsonl'))).toBe(true);
  });

  it('fills in what came before the part the database has, and changes none of it', async () => {
    november();
    put(logFile('c1'), jsonl([message('c1', 0, 'one'), message('c1', 1, 'old two')]));
    await withStore(async (store) => {
      await store.records.append([message('c1', 1, 'two'), message('c1', 2, 'three')] as never);
      await takeIn(store);
      expect(await texts(store, 'c1')).toEqual(['one', 'two', 'three']);
    });
  });

  it('a history cut off part way is finished on the next start', async () => {
    november();
    const all = Array.from({ length: 450 }, (_, i) => message('c1', i, `m${i}`));
    put(logFile('c1'), jsonl(all));
    await withStore(async (store) => {
      const cut = new OldChatLogs(
        { db: { read: store.db.read.bind(store.db), write: writeThenStop } } as never,
        account,
        logger,
      );
      async function writeThenStop(op: never, params: never) {
        const result = await store.db.write(op, params);
        void cut.stop();
        return result;
      }
      await cut.takeIn();
      expect(existsSync(logFile('c1'))).toBe(true);
      expect(await store.records.messageCount('c1')).toBe(200);
      await takeIn(store);
      expect(await store.records.messageCount('c1')).toBe(450);
      expect(existsSync(logFile('c1'))).toBe(false);
    });
  });

  it('a chat given its history before is not given it again', async () => {
    november();
    put(logFile('c1'), jsonl([message('c1', 0, 'one'), message('c1', 1, 'since removed')]));
    await withStore(async (store) => {
      await store.records.append([message('c1', 0, 'one')] as never);
      await takeIn(store);
      expect(await texts(store, 'c1')).toEqual(['one']);
    });
  });
});
