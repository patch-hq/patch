// Shared settings (spec/01 § Settings): the server is the source of truth, and
// every host runs from the snapshot it was last sent.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  generateUserKeypair,
  mintSurfaceCredential,
  type ClaudeTokenValidation,
} from '@patch/auth';
import {
  createCatalogue,
  DEFAULT_SHARED_SETTINGS,
  SettingsChangedEvent,
  type PromptEntry,
  type WireEvent,
} from '@patch/wire';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '@patch/wire/jobs';
import { DEFAULT_VOICE_AGENT } from '@patch/wire/audio';
import {
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_SWEEP_PROMPT,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
} from '@patch/wire';
import {
  SettingsError,
  SharedSettingsService,
  type SharedSettingsOptions,
} from '../src/shared-settings/index.js';
import { forgetKey, memoryKeyStore } from './helpers/key-store.js';
import { buildAll } from '../src/app.js';
import { Registry } from '../src/registry.js';
import { InProcessHostLink } from './helpers/in-process-host-link.js';

const promptEntry = (id: string, over: Partial<PromptEntry> = {}): PromptEntry => ({
  id,
  group: 'Chat agent',
  title: id,
  readBy: 'a test',
  default: `default of ${id}`,
  slots: [],
  sentTo: { providers: ['claude'] },
  owner: 'patch',
  ...over,
});
/** A small catalogue: the real one fills in as the catalogue content lands. */
const catalogue = createCatalogue([
  promptEntry('goal.judge.core'),
  promptEntry('goal.slotted', {
    default: 'Rule on {goals}.',
    slots: [{ name: 'goals', meaning: 'the goals', required: true }],
  }),
  promptEntry('note.goal-set'),
  promptEntry('agent.manager-prompt', { default: DEFAULT_MANAGER_PROMPT }),
  promptEntry('tool.patch_notify'),
]);

const TOKEN_A = 'sk-ant-oat01-fake-token-aaaaaaaaaaaa';
const TOKEN_B = 'sk-ant-oat01-fake-token-bbbbbbbbbbbb';
const GROQ = 'gsk_fake_groq_key_for_tests_1234';

/** A provider that accepts every key, or refuses it. */
const providerAnswers = (status: number) => async () => new Response('{}', { status });

/** Every file under `dir`, recursively, as one string. */
function everythingOnDisk(dir: string): string {
  let out = '';
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out += statSync(p).isDirectory() ? everythingOnDisk(p) : readFileSync(p, 'utf8');
  }
  return out;
}

/** Validates any token, naming the organisation the test assigned it. */
const orgs: Record<string, string> = { [TOKEN_A]: 'org-a', [TOKEN_B]: 'org-b' };
const validateClaude = async (token: string): Promise<ClaudeTokenValidation> =>
  token === 'bad'
    ? { kind: 'rejected', message: 'Anthropic rejected this token (HTTP 401)' }
    : token === 'offline'
      ? { kind: 'unreachable', message: 'Could not reach Anthropic' }
      : { kind: 'valid', ...(orgs[token] ? { organizationId: orgs[token] } : {}) };

describe('SharedSettingsService', () => {
  let dir: string;
  let sent: Array<{ hostId: string; event: WireEvent }>;
  let broadcasts: SettingsChangedEvent[];
  let online: string[];
  const make = (extra: Partial<SharedSettingsOptions> = {}) =>
    new SharedSettingsService({
      hostName: (id) => id,
      dataDir: dir,
      keyStore: memoryKeyStore(dir),
      sendToHost: (hostId, event) => {
        sent.push({ hostId, event });
      },
      onlineHostIds: () => online,
      broadcast: (e) => broadcasts.push(e),
      hostName: (id) => ({ d1: 'hetzner', d2: 'mac' })[id] ?? id,
      hostGone: (id) => `${{ d1: 'hetzner', d2: 'mac' }[id] ?? id} is offline`,
      validateClaude,
      validateOpenAIKey: async (k) =>
        k.startsWith('sk-')
          ? { ok: true }
          : { ok: false, message: 'OpenAI refused the key (HTTP 401)' },
      ...extra,
    });
  let service: SharedSettingsService;

  const snapshots = (hostId?: string) =>
    sent.filter(
      (s): s is { hostId: string; event: Extract<WireEvent, { type: 'settings.snapshot' }> } =>
        s.event.type === 'settings.snapshot' && (hostId === undefined || s.hostId === hostId),
    );

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-shared-settings-'));
    sent = [];
    broadcasts = [];
    online = [];
    service = make();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('puts a ChatGPT account out of the order and back, as a Claude account', async () => {
    const a = await service.addCodexApiKey('sk-aaaaaaaaaaaaaaaa', 'A');
    await service.addCodexApiKey('sk-bbbbbbbbbbbbbbbb', 'B');
    const labels = () => service.secretsSummary().codex.map((x) => `${x.label}:${x.auto ?? 'on'}`);
    service.setAuto('codex', a.id, false);
    expect(labels()).toEqual(['B:on', 'A:false']);
    service.setAuto('codex', a.id, true);
    expect(labels()).toEqual(['B:on', 'A:true']);
  });

  it('starts from the defaults and reads an old preferences file as a partial one', () => {
    expect(service.current()).toMatchObject({
      ...DEFAULT_SHARED_SETTINGS,
      agentIdentity: {
        ...DEFAULT_SHARED_SETTINGS.agentIdentity,
        name: expect.stringMatching(/^Patch agent [A-Za-z0-9_-]{8}$/),
      },
    });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepEnabled: false }));
    expect(make().current()).toMatchObject({
      ...DEFAULT_SHARED_SETTINGS,
      sweepEnabled: false,
      agentIdentity: { name: expect.stringMatching(/^Patch agent [A-Za-z0-9_-]{8}$/) },
    });
  });

  it('limit behaviour: today’s behaviour by default, and an older file keeps what it meant', () => {
    // On (the old default) was failover plus resume at reset: other_account.
    expect(service.current().limitBehaviour).toBe('other_account');
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ autoResumeRateLimit: true }));
    expect(make().current().limitBehaviour).toBe('other_account');
    // Off asked the user before anything ran again.
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ autoResumeRateLimit: false }));
    expect(make().current().limitBehaviour).toBe('switch_provider');
    // A file that already has the new setting is taken at its word.
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ autoResumeRateLimit: true, limitBehaviour: 'resume_at_reset' }),
    );
    expect(make().current().limitBehaviour).toBe('resume_at_reset');
  });

  it('limit behaviour: keeps the retired on/off in step for older hosts and surfaces', () => {
    service.update({ limitBehaviour: 'switch_provider' });
    expect(service.current().autoResumeRateLimit).toBe(false);
    service.update({ limitBehaviour: 'resume_at_reset' });
    expect(service.current().autoResumeRateLimit).toBe(true);
    // An older client writing only the old setting gets the behaviour it meant.
    service.update({ autoResumeRateLimit: false });
    expect(service.current().limitBehaviour).toBe('switch_provider');
    expect(() => service.update({ limitBehaviour: 'sometimes' as never })).toThrow(SettingsError);
  });

  it('prompt overrides: a write merges by id, so two surfaces editing different prompts keep both edits', () => {
    service = make({ promptCatalogue: catalogue });
    const edit = (text: string) => ({ text, baseHash: 'h', editedAt: 1 });
    expect(service.current().promptOverrides).toEqual({});
    service.update({ promptOverrides: { 'goal.judge.core': edit('one') } });
    service.update({ promptOverrides: { 'note.goal-set': edit('two') } });
    expect(Object.keys(service.current().promptOverrides).sort()).toEqual([
      'goal.judge.core',
      'note.goal-set',
    ]);
    // null removes that id and leaves the other; an unrelated write leaves both.
    service.update({ promptOverrides: { 'goal.judge.core': null } });
    service.update({ sweepEnabled: true });
    expect(service.current().promptOverrides).toEqual({ 'note.goal-set': edit('two') });
  });

  it('a save that breaks a prompt’s rules is refused with the prompt named, and nothing is half-saved', () => {
    service = make({ promptCatalogue: catalogue });
    const edit = (text: string) => ({ text, baseHash: 'h', editedAt: 1 });
    const before = service.currentVersion();
    let refusal: unknown;
    try {
      service.update({
        sweepEnabled: true,
        promptOverrides: {
          'note.goal-set': edit('fine'),
          'goal.slotted': edit('no slot, and {typo}'),
          'no.such.prompt': edit('x'),
        },
      });
    } catch (e) {
      refusal = e;
    }
    expect(refusal).toBeInstanceOf(SettingsError);
    expect(refusal).toMatchObject({ status: 400, code: 'invalid_prompt' });
    const message = (refusal as SettingsError).message;
    expect(message).toContain('goal.slotted: it must keep {goals}');
    expect(message).toContain('goal.slotted: {typo} is not a slot of this prompt');
    expect(message).toContain('no.such.prompt: there is no prompt with that id');
    expect(service.currentVersion()).toBe(before);
    expect(service.current().promptOverrides).toEqual({});
    expect(service.current().sweepEnabled).toBe(DEFAULT_SHARED_SETTINGS.sweepEnabled);
  });

  describe('the legacy prompt fields (expand, then contract)', () => {
    const legacySettings = {
      managerPrompt: 'my manager',
      voiceGuestPrompt: 'my guest',
      goalGuidance: 'my guidance',
      harnessToolsPrompt: '',
      toolPromptOverrides: { patch_notify: 'my notify' },
    };

    it('moves a settings file written before the catalogue into promptOverrides, once', () => {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(legacySettings));
      const migrated = make({ promptCatalogue: catalogue });
      const overrides = migrated.current().promptOverrides;
      expect(Object.keys(overrides).sort()).toEqual([
        'agent.manager-prompt',
        'agent.tools-guidance',
        'goal.judge.guidance',
        'tool.patch_notify',
        'voice.guest',
      ]);
      expect(overrides['agent.tools-guidance']?.text).toBe('');
      expect(overrides['tool.patch_notify']?.baseHash).toMatch(/^[0-9a-f]{64}$/);
      // The file is rewritten with the state recording the migration, so it does not run again.
      expect(JSON.parse(readFileSync(join(dir, 'settings-state.json'), 'utf8'))).toMatchObject({
        promptMigration: 1,
      });
      // A restart changes nothing, and an edit made since is not replaced by the legacy file.
      migrated.update({ promptOverrides: { 'voice.guest': null } });
      const again = make({ promptCatalogue: catalogue });
      expect(again.current().promptOverrides['voice.guest']).toBeUndefined();
      expect(again.current().voiceGuestPrompt).toBe(DEFAULT_SHARED_SETTINGS.voiceGuestPrompt);
      expect(again.currentVersion()).toBe(migrated.currentVersion());
    });

    it('a snapshot to an old host still carries the legacy fields, derived from the overrides', () => {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(legacySettings));
      const svc = make({ promptCatalogue: catalogue });
      online = ['old-host'];
      svc.hostOnline('old-host');
      const settings = snapshots('old-host').at(-1)!.event.settings;
      expect(settings).toMatchObject({
        managerPrompt: 'my manager',
        voiceGuestPrompt: 'my guest',
        goalGuidance: 'my guidance',
        harnessToolsPrompt: '',
        toolPromptOverrides: { patch_notify: 'my notify' },
        // A prompt nobody edited reads as its default.
        voiceInstructions: DEFAULT_SHARED_SETTINGS.voiceInstructions,
      });
      expect(Object.keys(settings.promptOverrides)).toHaveLength(5);
      // An edit made through the new field reaches the old one at the next snapshot.
      svc.update({
        promptOverrides: { 'agent.manager-prompt': { text: 'newer', baseHash: 'h', editedAt: 2 } },
      });
      expect(snapshots('old-host').at(-1)!.event.settings.managerPrompt).toBe('newer');
    });

    it('a legacy write from an older surface is written through, and is not a whole-record replace', () => {
      const svc = make({ promptCatalogue: catalogue });
      svc.update({ managerPrompt: 'phone edit', toolPromptOverrides: { patch_notify: 'phone' } });
      expect(svc.current().promptOverrides['agent.manager-prompt']?.text).toBe('phone edit');
      expect(svc.current().promptOverrides['tool.patch_notify']?.text).toBe('phone');
      // The phone sends only what it changed; the web's edit of another prompt survives.
      svc.update({
        promptOverrides: { 'note.goal-set': { text: 'web edit', baseHash: 'h', editedAt: 3 } },
      });
      svc.update({ voiceGuestPrompt: 'phone again' });
      expect(Object.keys(svc.current().promptOverrides).sort()).toEqual([
        'agent.manager-prompt',
        'note.goal-set',
        'tool.patch_notify',
        'voice.guest',
      ]);
      // Writing the default back through the old field clears the edit.
      svc.update({ managerPrompt: DEFAULT_MANAGER_PROMPT });
      expect(svc.current().promptOverrides['agent.manager-prompt']).toBeUndefined();
      expect(svc.current().managerPrompt).toBe(DEFAULT_MANAGER_PROMPT);
    });

    it('two surfaces editing different prompts, one by each route, do not clobber each other', () => {
      const svc = make({ promptCatalogue: catalogue });
      const web = (id: string, text: string) =>
        svc.update({ promptOverrides: { [id]: { text, baseHash: 'h', editedAt: 5 } } });
      web('tool.patch_notify', 'web notify');
      svc.update({ voiceInstructions: 'phone voice' });
      web('note.goal-set', 'web note');
      svc.update({ toolPromptOverrides: { patch_notify: 'web notify' } });
      expect(
        Object.fromEntries(
          Object.entries(svc.current().promptOverrides).map(([id, o]) => [id, o.text]),
        ),
      ).toEqual({
        'tool.patch_notify': 'web notify',
        'voice.instructions': 'phone voice',
        'note.goal-set': 'web note',
      });
    });

    it('a legacy write that breaks a prompt the catalogue has is refused, not dropped', () => {
      const svc = make({
        promptCatalogue: createCatalogue([
          promptEntry('agent.manager-prompt', {
            default: 'Hello {who}',
            slots: [{ name: 'who', meaning: 'who', required: true }],
          }),
        ]),
      });
      expect(() => svc.update({ managerPrompt: 'no slot' })).toThrow(/agent\.manager-prompt/);
      expect(svc.current().managerPrompt).toBe(DEFAULT_MANAGER_PROMPT);
    });
  });

  it('finished chats: off by default, and a mode write keeps the retired sweep pair in step', () => {
    expect(service.current().managerWake).toBe('off');
    expect(service.current().managerWakeIntervalMinutes).toBe(30);
    service.update({ managerWake: 'batched', managerWakeIntervalMinutes: 60 });
    expect(service.current()).toMatchObject({ sweepEnabled: true, sweepIntervalMinutes: 60 });
    service.update({ managerWake: 'each' });
    expect(service.current()).toMatchObject({ sweepEnabled: true, sweepIntervalMinutes: 0 });
    service.update({ managerWake: 'off' });
    expect(service.current().sweepEnabled).toBe(false);
    expect(() => service.update({ managerWakeIntervalMinutes: 0 })).toThrow(SettingsError);
  });

  it('finished chats: an older surface writing the sweep pair gets the mode it meant', () => {
    service.update({ sweepEnabled: true, sweepIntervalMinutes: 0 });
    expect(service.current().managerWake).toBe('each');
    service.update({ sweepIntervalMinutes: 15 });
    expect(service.current()).toMatchObject({
      managerWake: 'batched',
      managerWakeIntervalMinutes: 15,
    });
    service.update({ sweepEnabled: false });
    expect(service.current().managerWake).toBe('off');
  });

  it('the retired single experimental switch turns on every per-feature switch once', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ experimentalFeatures: true, experimentalFiles: false }),
    );
    const s = make().current();
    expect(s).toMatchObject({
      experimentalTerminal: true,
      experimentalManager: true,
      experimentalPhoneControl: true,
      experimentalFiles: false,
      experimentalInbox: false,
      experimentalTriage: false,
      experimentalFeatures: false,
    });
  });

  it('finished chats: a file from before them gains the mode its sweep meant', () => {
    const load = (raw: object) => {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(raw));
      return make().current();
    };
    expect(load({ sweepEnabled: false, sweepIntervalMinutes: 0 }).managerWake).toBe('off');
    expect(load({ sweepEnabled: true, sweepIntervalMinutes: 0 }).managerWake).toBe('each');
    expect(load({ sweepEnabled: true, sweepIntervalMinutes: 120 })).toMatchObject({
      managerWake: 'batched',
      managerWakeIntervalMinutes: 120,
    });
    // A file that already has the mode is taken at its word.
    expect(load({ sweepEnabled: true, managerWake: 'off' }).managerWake).toBe('off');
  });

  it('the Manager prompt: the default, never carried over from the sweep prompt', () => {
    expect(service.current().managerPrompt).toBe(DEFAULT_MANAGER_PROMPT);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepPrompt: 'Say yes to tests.' }));
    const loaded = make();
    expect(loaded.current().managerPrompt).toBe(DEFAULT_MANAGER_PROMPT);
    loaded.update({ managerPrompt: 'Edited.' });
    expect(make().current().managerPrompt).toBe('Edited.');
  });

  it('the Manager prompt: an untouched sweep default seeded by an earlier release is reset, an edited one kept', () => {
    const named = DEFAULT_SWEEP_PROMPT.replaceAll('the user', 'Sam');
    for (const seeded of [DEFAULT_SWEEP_PROMPT, named]) {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ managerPrompt: seeded }));
      expect(make().current().managerPrompt).toBe(DEFAULT_MANAGER_PROMPT);
    }
    const edited = named.replace(
      '(No standing instructions yet. Add them here.)',
      '- Asked to deploy: "Not yet."',
    );
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ managerPrompt: edited }));
    expect(make().current().managerPrompt).toBe(edited);
  });

  it('the Manager folder: empty or absolute, anything else refused', () => {
    expect(service.current().managerFolder).toBe('');
    expect(service.update({ managerFolder: '/srv/work' }).managerFolder).toBe('/srv/work');
    expect(service.update({ managerFolder: 'C:\\work' }).managerFolder).toBe('C:\\work');
    expect(service.update({ managerFolder: '' }).managerFolder).toBe('');
    expect(() => service.update({ managerFolder: 'work' })).toThrow(SettingsError);
  });

  it('has each experimental feature off by default, and a write persists across a restart', () => {
    expect(service.current().experimentalTerminal).toBe(false);
    expect(service.update({ experimentalTerminal: true }).experimentalTerminal).toBe(true);
    expect(make().current().experimentalTerminal).toBe(true);
    expect(make().current().experimentalFiles).toBe(false);
  });

  it('a settings file from before the Manager redesign loads, with the sweep off and the old prompt replaced', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        sweepEnabled: true,
        stalledThresholdMinutes: 15,
        sweepPrompt: 'old prompt that returns nudge/wake/flag',
        sweepIntervalMinutes: 10,
      }),
    );
    const loaded = make().current();
    expect(loaded.sweepEnabled).toBe(false);
    expect(loaded.sweepPrompt).toBe(DEFAULT_SHARED_SETTINGS.sweepPrompt);
    expect(loaded.sweepIntervalMinutes).toBe(10);
    expect(loaded.managerWake).toBe('off');
    expect('stalledThresholdMinutes' in loaded).toBe(false);
  });

  it('the retired title and status switches become autoJobs: the title keeps its value, the status line is gone', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ titleGenerationEnabled: false, statusGenerationEnabled: true }),
    );
    const loaded = make().current();
    expect(loaded.autoJobs).toEqual({ ...DEFAULT_SHARED_SETTINGS.autoJobs, title: false });
    expect('titleGenerationEnabled' in loaded).toBe(false);
    expect('statusGenerationEnabled' in loaded).toBe(false);
  });

  it('a file with neither switch gets the defaults: only titles and tool-run labels on', () => {
    expect(make().current().autoJobs).toEqual({
      title: true,
      toolRunLabels: true,
      sendBackSummary: false,
    });
  });

  it('direct calls are one setup now: an empty per-device map goes, one with a setup stops the load', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ deviceDirectCall: {} }));
    const loaded = make().current();
    expect('deviceDirectCall' in loaded).toBe(false);
    expect(loaded.directCall).toBeUndefined();
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ deviceDirectCall: { s1: { stt: { engine: 'groq' } } } }),
    );
    expect(() => make().current()).toThrow(/deviceDirectCall/);
  });

  it('a voice agent setup stored before the Local voice agent gains its default setup', () => {
    const { local, ...before } = DEFAULT_VOICE_AGENT.setups;
    void local;
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ voiceAgent: { provider: 'openai', setups: before } }),
    );
    const loaded = make().current();
    expect(loaded.voiceAgent.provider).toBe('openai');
    expect(loaded.voiceAgent.setups.local).toEqual(DEFAULT_VOICE_AGENT.setups.local);
    expect(loaded.voiceAgent.setups.openai).toEqual(before.openai);
  });

  it('a file that still holds the retired automatic-continue switch loads without it', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ autoContinueInterrupted: true, defaultModel: 'claude-opus-5' }),
    );
    const loaded = make().current();
    expect('autoContinueInterrupted' in loaded).toBe(false);
    expect(loaded.defaultModel).toBe('claude-opus-5');
  });

  it('voice devices follow the call mode, and hosts share the one speech-to-text engine', () => {
    const write = (raw: object): void =>
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(raw));
    const oldVoice = {
      dictation: { phone: 'device', computer: 'whisper', tidy: true },
      meeting: 'local',
      deviceAnswer: 'direct',
    };
    // The host's own engine, when it named one, becomes the account's.
    write({
      voiceDevicePrompt: 'old prompt',
      speechBackend: 'local',
      voiceConfig: { ...oldVoice, speechToText: 'groq' },
    });
    const named = make().current();
    expect('voiceDevicePrompt' in named).toBe(false);
    expect('speechBackend' in named).toBe(false);
    expect(named.voiceConfig).toEqual({
      speechToText: 'whisper',
      dictation: { phone: 'device', computer: 'whisper', tidy: true },
      meeting: 'local',
    });
    // `auto` and `off` named no engine: the call engine stands.
    for (const speechBackend of ['auto', 'off']) {
      write({ speechBackend, voiceConfig: { ...oldVoice, speechToText: 'parakeet' } });
      expect(make().current().voiceConfig.speechToText).toBe('parakeet');
    }
    // A voice config saved before speech to text and the meeting engine were settings.
    write({ voiceConfig: { dictation: oldVoice.dictation } });
    expect(make().current().voiceConfig).toMatchObject({ speechToText: 'groq', meeting: 'local' });
  });

  it('gives every deployment a stable public name from its generated identity key', () => {
    const first = service.current().agentIdentity.name;
    expect(make().current().agentIdentity.name).toBe(first);
    const otherDir = mkdtempSync(join(tmpdir(), 'patch-shared-settings-other-'));
    try {
      dir = otherDir;
      expect(make().current().agentIdentity.name).not.toBe(first);
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('has the job autonomy prompt at its default, including for a settings file written before it existed', () => {
    expect(service.current().jobAutonomyPrompt).toBe(DEFAULT_JOB_AUTONOMY_PROMPT);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepEnabled: false }));
    expect(make().current().jobAutonomyPrompt).toBe(DEFAULT_JOB_AUTONOMY_PROMPT);
  });

  it('has no tool prompt edits by default, keeps them across a restart, and refuses an empty one', () => {
    expect(service.current().toolPromptOverrides).toEqual({});
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepEnabled: false }));
    expect(make().current().toolPromptOverrides).toEqual({});
    service.update({ toolPromptOverrides: { patch_peek: 'Edited.' } });
    expect(make().current().toolPromptOverrides).toEqual({ patch_peek: 'Edited.' });
    expect(() => service.update({ toolPromptOverrides: { patch_peek: '' } })).toThrow();
  });

  it('keeps the newlines in a multi-line job autonomy prompt, across a restart', () => {
    const text = 'First line.\n\nSecond line.\n- third\n';
    service.update({ jobAutonomyPrompt: text });
    expect(service.current().jobAutonomyPrompt).toBe(text);
    expect(make().current().jobAutonomyPrompt).toBe(text);
  });

  it('gains the shared tools and Claude Code settings from a settings file written before they existed', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepEnabled: false }));
    const settings = make().changedEvent().settings;
    expect(settings.harnessMcpServers).toEqual([]);
    expect(settings.claudeSettingsJson).toBe('');
    expect(settings.patchMcpEnabled).toBe(true);
    expect(SettingsChangedEvent.safeParse(make().changedEvent()).success).toBe(true);
  });

  it('refuses Claude Code settings text that is not a JSON object, and keeps what it had', () => {
    service.update({ claudeSettingsJson: '{"model":"opus"}' });
    for (const bad of ['{"model":', '[1]', '"x"']) {
      expect(() => service.update({ claudeSettingsJson: bad })).toThrow(/JSON object/);
    }
    expect(service.current().claudeSettingsJson).toBe('{"model":"opus"}');
    expect(() => service.update({ claudeSettingsJson: '' })).not.toThrow();
  });

  it('takes a host’s own tools and Claude Code keys once, the account’s own winning, and tells every host', () => {
    online = ['d1', 'd2'];
    service.update({ claudeSettingsJson: '{"model":"opus"}' });
    sent = [];
    const server = {
      name: 'a',
      command: 'x',
      args: [],
      env: {},
      enabled: true,
      voice: false,
      voiceOff: [],
    };
    const handoff = (hostId: string, command: string, settings: string): WireEvent =>
      ({
        type: 'host.handoff',
        hostId,
        harnessMcpServers: [{ ...server, command }],
        claudeSettingsJson: settings,
      }) as WireEvent;
    service.handleHostEvent(handoff('d1', 'x', '{"model":"sonnet","theme":"dark"}'));
    service.handleHostEvent(handoff('d2', 'y', '{"theme":"light","env":{}}'));
    const now = service.current();
    expect(now.harnessMcpServers.map((s) => [s.name, s.enabled])).toEqual([
      ['a', true],
      ['a-mac', false],
    ]);
    expect(JSON.parse(now.claudeSettingsJson)).toEqual({ model: 'opus', theme: 'dark', env: {} });
    expect(snapshots('d2').length).toBeGreaterThan(0);
    sent = [];
    service.handleHostEvent(handoff('d1', 'x', '{"theme":"dark"}'));
    expect(snapshots()).toEqual([]);
  });

  it('refuses to start on a settings file with a key that is present and wrong', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sweepEnabled: 'yes' }));
    expect(() => make()).toThrow(/not valid settings/);
  });

  it('sends a connecting host the snapshot, without the web bot key', () => {
    online = ['d1'];
    service.hostOnline('d1');
    expect(sent.map((s) => s.event.type)).toEqual(['settings.snapshot']);
    expect(snapshots('d1')[0]!.event.secrets).not.toHaveProperty('webBotAuthKey');
  });

  it('still snapshots every host when one ChatGPT account holds malformed authJson, and says so', async () => {
    service.handleHostEvent({
      type: 'settings.account_signed_in',
      hostId: 'd1',
      requestId: 'r',
      account: { id: 'bad', label: 'Broken', kind: 'chatgpt', authJson: 'not json' },
    });
    service.handleHostEvent({
      type: 'settings.account_signed_in',
      hostId: 'd1',
      requestId: 'r2',
      account: {
        id: 'good',
        label: 'Fine',
        kind: 'chatgpt',
        authJson: JSON.stringify({ tokens: { access_token: 'a', refresh_token: 'r' } }),
      },
    });
    online = ['d1'];
    service.hostOnline('d1');
    await new Promise((r) => setTimeout(r, 10));
    sent = [];
    service.hostOnline('d1');
    const snap = snapshots('d1');
    expect(snap).toHaveLength(1);
    expect(snap[0]!.event.secrets.codex.map((a) => a.id)).toEqual(['good']);
    expect(service.changedEvent().problem).toContain('Broken');
  });

  it("stores a provider's own settings and refuses an unknown one or an out-of-range value", () => {
    expect(service.current().providerSettings).toEqual({});
    service.update({ providerSettings: { claude: { cleanupPeriodDays: 90 } } });
    expect(service.current().providerSettings).toEqual({ claude: { cleanupPeriodDays: 90 } });
    expect(() => service.update({ providerSettings: { claude: { nope: 1 } } })).toThrow(
      /Claude has no setting nope/,
    );
    expect(() => service.update({ providerSettings: { nope: { a: 1 } } })).toThrow(
      /unknown provider/,
    );
    for (const bad of [0, 2.5, 4000]) {
      expect(() =>
        service.update({ providerSettings: { claude: { cleanupPeriodDays: bad } } }),
      ).toThrow(/whole number from 1 to 3650/);
    }
    expect(service.current().providerSettings).toEqual({ claude: { cleanupPeriodDays: 90 } });
  });

  it("takes Codex's and each ACP agent's own settings, each only as its own kind allows", () => {
    service.update({
      providerSettings: {
        codex: { 'history.persistence': 0, 'history.max_bytes': 50 },
        'acp:gemini': { 'general.sessionRetention.maxAge': 7 },
      },
    });
    expect(service.current().providerSettings).toEqual({
      codex: { 'history.persistence': 0, 'history.max_bytes': 50 },
      'acp:gemini': { 'general.sessionRetention.maxAge': 7 },
    });
    expect(() =>
      service.update({ providerSettings: { codex: { 'history.persistence': 2 } } }),
    ).toThrow(/on \(1\) or off \(0\)/);
    expect(() =>
      service.update({
        providerSettings: { 'acp:gemini': { 'general.sessionRetention.maxAge': 0 } },
      }),
    ).toThrow(/from 1 to 3650/);
    // An agent with no settings of its own has none to set.
    expect(() =>
      service.update({
        acpAgents: [{ id: 'gemini', label: 'Gemini CLI', command: 'gemini', args: ['--acp'] }],
        providerSettings: { 'acp:gemini': { 'general.sessionRetention.maxAge': 7 } },
      }),
    ).toThrow(/unknown provider: acp:gemini/);
  });

  it('stores model endpoints in the settings and their keys only as secrets', async () => {
    expect(service.current().modelEndpoints).toBeUndefined();
    const ollama = {
      id: 'ollama',
      label: 'Ollama',
      api: 'openai' as const,
      baseUrl: 'http://127.0.0.1:11434/v1',
    };
    const router = {
      id: 'router',
      label: 'LiteLLM',
      api: 'anthropic' as const,
      baseUrl: 'http://h:4000',
    };
    service.update({ modelEndpoints: [ollama, router] });
    expect(() => service.update({ modelEndpoints: [ollama, ollama] })).toThrow(/share an id/);
    expect(() => service.update({ modelEndpoints: [{ ...ollama, baseUrl: 'not a url' }] })).toThrow(
      /invalid/i,
    );
    expect(() => service.setEndpointKey('nope', 'sk-1234')).toThrow(/No model endpoint nope/);

    // LiteLLM's own example key is seven characters: short keys are accepted, but never shown.
    service.setEndpointKey('router', 'sk-1234');
    service.setEndpointKey('ollama', 'sk-a-much-longer-endpoint-key-9876');
    expect(service.secretsSummary().endpointKeys).toEqual([
      { id: 'router' },
      { id: 'ollama', last4: '9876' },
    ]);
    expect(JSON.stringify(service.current())).not.toContain('sk-1234');
    expect(everythingOnDisk(dir)).not.toContain('9876');

    online = ['d1'];
    service.hostOnline('d1');
    await new Promise((r) => setTimeout(r, 10));
    const snap = snapshots('d1').at(-1)!.event;
    expect(snap.settings.modelEndpoints).toHaveLength(2);
    expect(snap.secrets.endpointKeys).toEqual({
      router: 'sk-1234',
      ollama: 'sk-a-much-longer-endpoint-key-9876',
    });

    // An endpoint taken out takes its key with it; with none left the field is gone.
    service.update({ modelEndpoints: [ollama] });
    expect(service.secretsSummary().endpointKeys).toEqual([{ id: 'ollama', last4: '9876' }]);
    service.revokeEndpointKey('ollama');
    expect(service.secretsSummary().endpointKeys).toBeUndefined();
    expect(() => service.revokeEndpointKey('ollama')).toThrow(/No key is saved/);
  });

  it('shares an MCP sign-in with hosts, renews it near expiry and says when renewal fails', async () => {
    const url = 'https://mcp.example.com/mcp';
    const soon = Date.now() + 60_000;
    const credential = {
      authorizationServerUrl: 'https://auth.example.com',
      clientId: 'c1',
      accessToken: 'old-access',
      refreshToken: 'r1',
      expiresAt: soon,
    };
    let fail = false;
    service = make({
      renewMcpOAuth: async (c) => {
        if (fail) throw new Error('refresh token revoked');
        return { ...c, accessToken: 'new-access', expiresAt: Date.now() + 3_600_000 };
      },
    });
    service.setMcpOAuth(url, credential);
    expect(service.secretsSummary().mcpOAuth).toEqual([{ url, expiresAt: soon }]);
    expect(JSON.stringify(service.secretsSummary())).not.toContain('old-access');

    online = ['d1'];
    service.hostOnline('d1');
    await new Promise((r) => setTimeout(r, 10));
    expect(snapshots('d1').at(-1)!.event.secrets.mcpOAuth?.[url]?.accessToken).toBe('old-access');

    await service.refreshCredentials();
    expect(service.secretsSummary().mcpOAuth?.[0]?.error).toBeUndefined();
    const renewed = snapshots('d1').at(-1)!.event.secrets.mcpOAuth?.[url];
    expect(renewed?.accessToken).toBe('new-access');

    // Not near expiry: left alone. Near expiry and refused: shown on the row, token kept.
    service.setMcpOAuth(url, { ...credential, expiresAt: soon });
    fail = true;
    await service.refreshCredentials();
    expect(service.secretsSummary().mcpOAuth).toEqual([
      { url, expiresAt: soon, error: 'refresh token revoked' },
    ]);

    service.revokeMcpOAuth(url);
    expect(service.secretsSummary().mcpOAuth).toBeUndefined();
    expect(() => service.revokeMcpOAuth(url)).toThrow(/Not signed in/);
  });

  it('holds an MCP server’s token for every host and shows a surface only that it is set', () => {
    const url = 'https://ha.example.com/api/mcp';
    online = ['d1'];
    service.setMcpToken(url, ' ha-token-123 ');
    expect(service.secretsSummary().mcpTokens).toEqual([url]);
    expect(JSON.stringify(service.secretsSummary())).not.toContain('ha-token-123');
    expect(snapshots('d1').at(-1)!.event.secrets.mcpTokens).toEqual({ [url]: 'ha-token-123' });
    expect(() => service.setMcpToken(url, 'has space')).toThrow(/whitespace/);

    service.revokeMcpToken(url);
    expect(service.secretsSummary().mcpTokens).toBeUndefined();
    expect(snapshots('d1').at(-1)!.event.secrets.mcpTokens).toBeUndefined();
    expect(() => service.revokeMcpToken(url)).toThrow(/no token/);
  });

  it('takes the tokens a host held, an account’s own token for the address winning', () => {
    const [ha, other] = ['https://ha.example.com/api/mcp', 'https://other.example.com/mcp'];
    online = ['d1'];
    service.setMcpToken(ha!, 'account-token');
    service.handleHostEvent({
      type: 'host.handoff',
      hostId: 'd1',
      mcpTokens: { [ha!]: 'host-token', [other!]: 'other-token' },
    } as WireEvent);
    expect(snapshots('d1').at(-1)!.event.secrets.mcpTokens).toEqual({
      [ha!]: 'account-token',
      [other!]: 'other-token',
    });
    // A restart keeps them: they are in the encrypted secrets, not in memory.
    expect(make().secretsSummary().mcpTokens).toEqual([ha, other]);
  });

  it('reads a settings file whose MCP server still names a Secrets entry', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        harnessMcpServers: [
          {
            name: 'home-assistant',
            url: 'http://homeassistant.local:8123/api/mcp',
            tokenSecret: 'HOME_ASSISTANT_TOKEN',
            enabled: true,
            voice: true,
            voiceOff: [],
          },
        ],
      }),
    );
    expect(make().current().harnessMcpServers).toEqual([
      {
        name: 'home-assistant',
        url: 'http://homeassistant.local:8123/api/mcp',
        enabled: true,
        voice: true,
        voiceOff: [],
      },
    ]);
  });

  it('turns the retired local model URL into the endpoint its chats continue on', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ localModelBaseUrl: 'http://127.0.0.1:11434/v1' }),
    );
    expect(make().current().modelEndpoints).toEqual([
      { id: 'local', label: 'Local model', api: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' },
    ]);
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ localModelBaseUrl: '' }));
    expect(make().current().modelEndpoints).toBeUndefined();
  });

  it('a file with settings the schema no longer has stops the server, naming them — nothing is rewritten', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        voiceConfig: {
          ...DEFAULT_SHARED_SETTINGS.voiceConfig,
          call: { backend: 'local', layer: 'direct', handoff: 'auto' },
        },
        retiredSpeechSetting: 'Kore',
      }),
    );
    expect(() => make()).toThrow(/retiredSpeechSetting/);
    expect(() => make()).toThrow(/call/);
  });

  it('never writes a secret in plaintext, and reads it back with the key', async () => {
    await service.addClaude(TOKEN_A, 'Work');
    service.setProviderKey('groq', GROQ);
    const disk = everythingOnDisk(dir);
    expect(disk).not.toContain(TOKEN_A);
    expect(disk).not.toContain(GROQ);
    expect(disk).not.toContain(service.webBotAuthKey());
    expect(
      make()
        .secretsSummary()
        .claude.map((a) => a.label),
    ).toEqual(['Work']);
    expect(statSync(join(dir, 'secrets.json')).mode & 0o777).toBe(0o600);
  });

  it('makes its own key on first start, into the key store and not the data folder, and keeps it', () => {
    const first = memoryKeyStore(dir).get();
    expect(first).toHaveLength(32);
    expect(existsSync(join(dir, 'secrets.key'))).toBe(false);
    make();
    expect(memoryKeyStore(dir).get()).toEqual(first);
    expect(service.changedEvent().problem).toBeUndefined();
  });

  it('names a first sign-in with no email plainly, numbering only a later one', async () => {
    const first = await service.addClaude('sk-ant-oat01-a');
    expect(first.label).toBe('Claude');
  });

  it('stores an Anthropic API key as a Claude account and reports it as an API key', async () => {
    const account = await service.addClaude('sk-ant-api03-key');
    expect(account.label).toBe('Claude API (paid)');
    const row = service.secretsSummary().claude.find((a) => a.id === account.id);
    expect(row).toMatchObject({ connected: true, kind: 'apiKey' });
  });

  it('starts without the key that locks its secrets, says why, and sends hosts nothing', async () => {
    await service.addClaude(TOKEN_A);
    forgetKey(dir);
    service = make();
    expect(service.changedEvent().problem).toMatch(
      /no longer has the key that locks them.*Delete .*secrets\.json/,
    );
    expect(existsSync(join(dir, 'secrets.json'))).toBe(true);
    online = ['d1'];
    service.hostOnline('d1');
    service.update({ sweepEnabled: false });
    expect(sent).toEqual([]);
    await expect(service.addClaude(TOKEN_B)).rejects.toMatchObject({
      status: 503,
      code: 'secrets_unreadable',
    });
    expect(() => service.setProviderKey('groq', GROQ)).toThrow(/no longer has the key/);
  });

  it('keeps the job default model apart from the new-chat default model', () => {
    expect(service.current().jobDefaultModel).toBe(DEFAULT_SHARED_SETTINGS.jobDefaultModel);
    service.update({ jobDefaultModel: 'claude-sonnet-5' });
    expect(service.current().jobDefaultModel).toBe('claude-sonnet-5');
    expect(service.current().defaultModel).toBe(DEFAULT_SHARED_SETTINGS.defaultModel);
    service.update({ defaultModel: 'claude-haiku-5' });
    expect(service.current().jobDefaultModel).toBe('claude-sonnet-5');
  });

  it('starts with the wrong key and says so', async () => {
    await service.addClaude(TOKEN_A);
    memoryKeyStore(dir).set(randomBytes(32));
    service = make();
    expect(service.changedEvent().problem).toMatch(/does not decrypt with this server's key/);
  });

  it('starts with a store that cannot keep its key, says why, and leaves the secrets alone', () => {
    const refusing = {
      get: () => {
        throw new Error("This computer's Linux is too old to keep Patch's keys safe.");
      },
      set: () => undefined,
    };
    const before = readFileSync(join(dir, 'secrets.json'), 'utf8');
    service = make({ keyStore: refusing });
    expect(service.changedEvent().problem).toMatch(/too old to keep Patch's keys safe/);
    expect(readFileSync(join(dir, 'secrets.json'), 'utf8')).toBe(before);
  });

  describe('a secrets.key left in the data folder by an older server', () => {
    const legacy = () => join(dir, 'secrets.key');

    it('is wrapped into the key store, checked against secrets.json, then deleted', async () => {
      await service.addClaude(TOKEN_A, 'Work');
      const key = memoryKeyStore(dir).get()!;
      forgetKey(dir);
      writeFileSync(legacy(), key.toString('base64'), { mode: 0o600 });
      service = make();
      expect(service.changedEvent().problem).toBeUndefined();
      expect(existsSync(legacy())).toBe(false);
      expect(memoryKeyStore(dir).get()).toEqual(key);
      expect(service.secretsSummary().claude.map((a) => a.label)).toEqual(['Work']);
    });

    it('stays, with the problem stated, when the store will not keep the key', async () => {
      await service.addClaude(TOKEN_A);
      const key = memoryKeyStore(dir).get()!;
      forgetKey(dir);
      writeFileSync(legacy(), key.toString('base64'));
      service = make({
        keyStore: {
          get: () => undefined,
          set: () => {
            throw new Error('the Keychain said no');
          },
        },
      });
      expect(service.changedEvent().problem).toMatch(/stays there: the Keychain said no/);
      expect(existsSync(legacy())).toBe(true);
    });

    it('stays when secrets.json does not decrypt with the stored copy', async () => {
      await service.addClaude(TOKEN_A);
      forgetKey(dir);
      writeFileSync(legacy(), randomBytes(32).toString('base64'));
      service = make();
      expect(service.changedEvent().problem).toMatch(/does not decrypt/);
      expect(existsSync(legacy())).toBe(true);
    });

    it('stays when what the store reads back is not what it was given', async () => {
      await service.addClaude(TOKEN_A);
      const key = memoryKeyStore(dir).get()!;
      writeFileSync(legacy(), key.toString('base64'));
      service = make({ keyStore: { get: () => undefined, set: () => undefined } });
      expect(service.changedEvent().problem).toMatch(/did not read back the same/);
      expect(existsSync(legacy())).toBe(true);
    });

    it('stays, and the stored key is left alone, when the store already holds a different one', async () => {
      await service.addClaude(TOKEN_A);
      const stored = memoryKeyStore(dir).get()!;
      writeFileSync(legacy(), randomBytes(32).toString('base64'));
      service = make();
      expect(service.changedEvent().problem).toMatch(/a different key is already stored/);
      expect(memoryKeyStore(dir).get()).toEqual(stored);
      expect(existsSync(legacy())).toBe(true);
    });

    it('is not a key when it is not 32 bytes', () => {
      writeFileSync(legacy(), 'not a key');
      expect(make().changedEvent().problem).toMatch(/not a key/);
      expect(existsSync(legacy())).toBe(true);
    });
  });

  it('bumps the version and pushes every change to online hosts and every surface', () => {
    online = ['d1', 'd2'];
    sent = [];
    const before = service.currentVersion();
    service.update({ chatNameInterval: 5 });
    expect(service.currentVersion()).toBe(before + 1);
    expect(snapshots().map((s) => s.hostId)).toEqual(['d1', 'd2']);
    expect(snapshots('d1')[0]!.event.settings.chatNameInterval).toBe(5);
    expect(broadcasts.at(-1)!.settings.chatNameInterval).toBe(5);
  });

  it('never puts a secret value on the surface frame', async () => {
    await service.addClaude(TOKEN_A);
    service.setProviderKey('groq', GROQ);
    const surfaceText = JSON.stringify(broadcasts);
    expect(surfaceText).not.toContain(TOKEN_A);
    expect(surfaceText).not.toContain(GROQ);
  });

  it('validates a pasted Claude token and refuses a second copy of an account', async () => {
    await expect(service.addClaude('bad')).rejects.toMatchObject({ code: 'credential_rejected' });
    await expect(service.addClaude('offline')).rejects.toMatchObject({
      code: 'credential_unreachable',
    });
    await service.addClaude(TOKEN_A, 'Work');
    orgs['sk-ant-oat01-same-org'] = 'org-a';
    await expect(service.addClaude('sk-ant-oat01-same-org')).rejects.toMatchObject({
      code: 'duplicate_account',
    });
    expect(service.secretsSummary().claude).toHaveLength(1);
  });

  it('reorders only when the order names each account exactly once', async () => {
    await service.addClaude(TOKEN_A, 'A');
    await service.addClaude(TOKEN_B, 'B');
    const [a, b] = service.accountIds('claude-code');
    expect(() => service.order('claude-code', [a!])).toThrow(SettingsError);
    service.order('claude-code', [b!, a!]);
    expect(service.secretsSummary().claude.map((x) => x.label)).toEqual(['B', 'A']);
  });

  it('keeps a disconnected account as a row, and removes one on delete', async () => {
    const acct = await service.addClaude(TOKEN_A, 'A');
    service.disconnect('claude-code', acct.id);
    expect(service.secretsSummary().claude).toEqual([
      { id: acct.id, label: 'A', connected: false, state: { state: 'signed_out' } },
    ]);
    service.remove('claude-code', acct.id);
    expect(service.secretsSummary().claude).toEqual([]);
  });

  it('refuses a host refresh that could overwrite the server credential', async () => {
    const acct = await service.addClaude(TOKEN_A, 'A');
    online = ['d1'];
    sent = [];
    service.handleHostEvent({
      type: 'settings.secret_update',
      hostId: 'd1',
      update: {
        backendId: 'claude-code',
        accountId: acct.id,
        credential: { accessToken: 'fresh', refreshToken: 'r' },
      },
    });
    expect(snapshots('d1')).toHaveLength(0);
    expect(service.secretsSummary().claude[0]?.connected).toBe(true);
  });

  it('records which version each host applied, and a refusal by name', () => {
    service.handleHostEvent({ type: 'settings.applied', hostId: 'd1', version: 4 });
    service.handleHostEvent({
      type: 'settings.applied',
      hostId: 'd2',
      version: 3,
      error: 'disk full',
    });
    expect(service.hostStates()).toEqual([
      { hostId: 'd1', appliedVersion: 4 },
      { hostId: 'd2', appliedVersion: 3, error: 'disk full' },
    ]);
  });

  it('drops the retired claudeSettings shape from an old settings file', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        sweepEnabled: false,
        claudeSettings: { shared: '{"model":"opus"}', darwin: '', linux: '' },
      }),
    );
    const reloaded = make();
    expect(reloaded.current()).not.toHaveProperty('claudeSettings');
    expect(reloaded.current().sweepEnabled).toBe(false);
    reloaded.update({ sweepEnabled: true });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).not.toHaveProperty(
      'claudeSettings',
    );
    expect(() => reloaded.update({ claudeSettings: {} } as never)).toThrow();
  });

  it('drops the retired providerPermissionDefaults from an old settings file', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ sweepEnabled: false, providerPermissionDefaults: { codex: 'default' } }),
    );
    const reloaded = make();
    expect(reloaded.current()).not.toHaveProperty('providerPermissionDefaults');
    expect(reloaded.current().sweepEnabled).toBe(false);
  });

  it('drops a saved goal judge prompt (an old full copy of the default) and starts with no guidance', () => {
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        sweepEnabled: false,
        goalEvalPrompt: 'You are judging... (old 4-verdict copy)',
      }),
    );
    const reloaded = make();
    expect(reloaded.current()).not.toHaveProperty('goalEvalPrompt');
    expect(reloaded.current().goalGuidance).toBe('');
    reloaded.update({ sweepEnabled: true });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).not.toHaveProperty(
      'goalEvalPrompt',
    );
  });

  it('a connecting host is sent the snapshot and asked for nothing: it holds no provider key', () => {
    online = [];
    const sent: string[] = [];
    const svc: SharedSettingsService = new SharedSettingsService({
      hostName: (id) => id,
      hostGone: (id) => `${id} is offline`,
      dataDir: dir,
      keyStore: memoryKeyStore(dir),
      sendToHost: (_hostId, event) => void sent.push(event.type),
      onlineHostIds: () => online,
      broadcast: () => undefined,
      keyCheckFetch: providerAnswers(200),
    });
    svc.setProviderKey('groq', GROQ);
    online = ['d1'];
    svc.hostOnline('d1');
    expect(sent).toEqual(['settings.snapshot']);
  });

  it('every key the account holds, Anthropic and Groq included, goes to a host in its snapshot', () => {
    online = ['d1'];
    const first: SharedSettingsService = new SharedSettingsService({
      hostName: (id) => id,
      hostGone: (id) => `${id} is offline`,
      dataDir: dir,
      keyStore: memoryKeyStore(dir),
      sendToHost: () => undefined,
      onlineHostIds: () => online,
      broadcast: () => undefined,
      keyCheckFetch: providerAnswers(200),
    });
    first.setProviderKey('anthropic', 'sk-ant-fake-anthropic-key-0001');
    first.setProviderKey('groq', GROQ);
    writeFileSync(
      join(dir, 'settings-state.json'),
      JSON.stringify({ version: 1, importedHosts: ['d1'] }),
    );
    const snapshots: Array<{ providerKeys: Record<string, string> }> = [];
    const svc: SharedSettingsService = new SharedSettingsService({
      hostName: (id) => id,
      hostGone: (id) => `${id} is offline`,
      dataDir: dir,
      keyStore: memoryKeyStore(dir),
      sendToHost: (_hostId, event) => {
        if (event.type === 'settings.snapshot') snapshots.push(event.secrets);
      },
      onlineHostIds: () => online,
      broadcast: () => undefined,
    });
    svc.hostOnline('d1');
    expect(snapshots.at(-1)!.providerKeys).toEqual({
      anthropic: 'sk-ant-fake-anthropic-key-0001',
      groq: GROQ,
    });
  });

  describe('the ElevenLabs speech model', () => {
    const hostWith = (hostId: string, models: string[] | null, refused: string[] = []): WireEvent =>
      ({
        type: 'host.host',
        voiceLocal: { whisper: false, parakeet: false, kokoro: false },
        voiceCatalog:
          models === null
            ? {}
            : {
                elevenlabs: {
                  speechModels: models.map((id) => ({ id, label: id })),
                  unavailableSpeechModels: refused.map((id) => ({
                    id,
                    label: id,
                    reason: 'unsupported_model',
                  })),
                  at: 1,
                },
              },
        autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
        hostId,
        hostName: hostId,
        platform: 'darwin',
        arch: 'arm64',
        hostVersion: '0.1.1',
        updateAvailable: false,
        permissionModeDefault: 'default',
        defaultModel: 'claude-opus-5',
        runsManager: false,
        backends: [],
        components: [],
      }) as WireEvent;

    it('takes a model every online host found calls can speak with', () => {
      online = ['d1', 'd2'];
      service.handleHostEvent(hostWith('d1', ['eleven_flash_v2_5', 'eleven_turbo_v2_5']));
      service.handleHostEvent(hostWith('d2', ['eleven_flash_v2_5', 'eleven_turbo_v2_5']));
      expect(service.update({ elevenLabsModel: 'eleven_turbo_v2_5' }).elevenLabsModel).toBe(
        'eleven_turbo_v2_5',
      );
    });

    it('refuses a model the hosts found calls cannot use, naming the ones they can', () => {
      online = ['d1'];
      service.handleHostEvent(hostWith('d1', ['eleven_flash_v2_5', 'eleven_turbo_v2_5']));
      expect(() => service.update({ elevenLabsModel: 'eleven_v4_turbo' })).toThrow(
        'ElevenLabs model eleven_v4_turbo cannot be used for calls. The models that can: eleven_flash_v2_5, eleven_turbo_v2_5.',
      );
      expect(service.current().elevenLabsModel).toBeUndefined();
    });

    it('takes a model the live stream refused for speech outside a call, not for calls', () => {
      online = ['d1'];
      service.handleHostEvent(hostWith('d1', ['eleven_flash_v2_5'], ['eleven_v4']));
      expect(service.update({ elevenLabsSpeechModel: 'eleven_v4' }).elevenLabsSpeechModel).toBe(
        'eleven_v4',
      );
      expect(() => service.update({ elevenLabsModel: 'eleven_v4' })).toThrow(
        /cannot be used for calls/,
      );
      expect(() => service.update({ elevenLabsSpeechModel: 'eleven_v9' })).toThrow(
        'ElevenLabs does not list a speech model eleven_v9. The models it lists: eleven_flash_v2_5, eleven_v4.',
      );
    });

    it('refuses any model when no online host has read the list', () => {
      online = ['d1'];
      service.handleHostEvent(hostWith('d1', null));
      service.handleHostEvent(hostWith('d2', ['eleven_flash_v2_5']));
      expect(() => service.update({ elevenLabsModel: 'eleven_flash_v2_5' })).toThrow(
        /No computer has read ElevenLabs' speech models yet/,
      );
    });
  });
});

describe('shared settings routes', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'patch-settings-routes-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  async function boot() {
    const user = generateUserKeypair(() => new Uint8Array(32).fill(45));
    const data = mkdtempSync(join(dir, 'data-'));
    const registry = Registry.load(data);
    registry.bootstrapAccount({ keypair: user });
    registry.upsertSurface({ surfaceId: 'srf-web', surfaceKind: 'web', label: 'web', issuedAt: 1 });
    registry.setDaemonKey({ hostId: 'd1', publicKey: user.publicKey, issuedAt: 1 });
    const jwt = await mintSurfaceCredential({
      userPrivateKey: user.privateKey,
      surfaceId: 'srf-web',
      surfaceKind: 'web',
      label: 'web',
    });
    const link = new InProcessHostLink();
    // No host attached at build: each test brings its host online itself.
    link.setHostId(null);
    const built = await buildAll({
      logger: false,
      registry,
      dataDir: data,
      hostLink: link,
      validateClaudeToken: validateClaude,
      keyCheckFetch: providerAnswers(401),
      jobsWatch: false,
      gcalSubscriptions: false,
    });
    return { built, link, auth: { authorization: `Bearer ${jwt}` }, data };
  }

  it('refuses an unauthenticated write', async () => {
    const { built } = await boot();
    try {
      const res = await built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/groq',
        payload: { value: GROQ },
      });
      expect(res.statusCode).toBe(401);
    } finally {
      await built.app.close();
    }
  });

  it('stores a provider key and answers with source and last four only', async () => {
    const { built, auth } = await boot();
    try {
      const res = await built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/groq',
        headers: auth,
        payload: { value: GROQ },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(GROQ);
      // The save answers with the provider's verdict (the test provider refuses every key).
      expect(res.json().secrets.providerKeys).toContainEqual({
        id: 'groq',
        set: true,
        last4: '1234',
        check: expect.objectContaining({ status: 'rejected' }),
      });
      const bad = await built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/groq',
        headers: auth,
        payload: { value: 'short' },
      });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe('invalid_value');
      const unknown = await built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/nonesuch',
        headers: auth,
        payload: { value: GROQ },
      });
      expect(unknown.statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });

  it('saves and clears an MCP server’s token by address, never showing it back', async () => {
    const { built, auth } = await boot();
    const url = 'https://ha.example.com/api/mcp';
    try {
      const put = await built.app.inject({
        method: 'PUT',
        url: '/api/mcp-token',
        headers: auth,
        payload: { url, value: 'ha-token-123' },
      });
      expect(put.statusCode).toBe(200);
      expect(put.body).not.toContain('ha-token-123');
      expect(put.json().secrets.mcpTokens).toEqual([url]);
      const del = await built.app.inject({
        method: 'DELETE',
        url: `/api/mcp-token?url=${encodeURIComponent(url)}`,
        headers: auth,
      });
      expect(del.statusCode).toBe(200);
      expect(del.json().secrets.mcpTokens).toBeUndefined();
    } finally {
      await built.app.close();
    }
  });

  it('sets, shows and clears the Anthropic workspace, and drops it with the key', async () => {
    const { built, auth } = await boot();
    const put = (workspaceId: string | null) =>
      built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/anthropic/workspace',
        headers: auth,
        payload: { workspaceId },
      });
    const anthropic = (body: { secrets: { providerKeys: { id: string }[] } }) =>
      body.secrets.providerKeys.find((k) => k.id === 'anthropic');
    try {
      expect((await put('wrkspc_01abc')).statusCode).toBe(404);
      await built.app.inject({
        method: 'PUT',
        url: '/api/providers/keys/anthropic',
        headers: auth,
        payload: { value: GROQ },
      });
      const bad = await put('Default');
      expect(bad.statusCode).toBe(400);
      expect(bad.json().error).toBe('invalid_value');
      const set = await put(' wrkspc_01abc ');
      expect(set.statusCode).toBe(200);
      expect(anthropic(set.json())).toMatchObject({ workspaceId: 'wrkspc_01abc' });
      const cleared = await put(null);
      expect(anthropic(cleared.json())).not.toHaveProperty('workspaceId');
      await put('wrkspc_01abc');
      const revoked = await built.app.inject({
        method: 'DELETE',
        url: '/api/providers/keys/anthropic',
        headers: auth,
      });
      expect(anthropic(revoked.json())).toEqual({ id: 'anthropic', set: false });
    } finally {
      await built.app.close();
    }
  });

  it('adds, reorders, disconnects and removes Claude accounts', async () => {
    const { built, auth } = await boot();
    try {
      const add = (token: string, label: string) =>
        built.app.inject({
          method: 'POST',
          url: '/api/accounts/claude-code',
          headers: auth,
          payload: { token, label },
        });
      expect((await add(TOKEN_A, 'A')).statusCode).toBe(200);
      const b = await add(TOKEN_B, 'B');
      const ids = (b.json().secrets.claude as { id: string }[]).map((a) => a.id);
      const rejected = await add('bad', 'C');
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json().error).toBe('credential_rejected');
      const order = await built.app.inject({
        method: 'PUT',
        url: '/api/accounts/claude-code/order',
        headers: auth,
        payload: { accountIds: [ids[1], ids[0]] },
      });
      expect((order.json().secrets.claude as { label: string }[]).map((a) => a.label)).toEqual([
        'B',
        'A',
      ]);
      const strategy = await built.app.inject({
        method: 'PUT',
        url: '/api/accounts/claude-code/strategy',
        headers: auth,
        payload: { strategy: 'round-robin' },
      });
      expect(strategy.json().settings.accountStrategy.claude).toBe('round-robin');
      const disc = await built.app.inject({
        method: 'POST',
        url: `/api/accounts/claude-code/${ids[0]}/disconnect`,
        headers: auth,
      });
      expect(
        disc.json().secrets.claude.find((a: { id: string }) => a.id === ids[0]).connected,
      ).toBe(false);
      const del = await built.app.inject({
        method: 'DELETE',
        url: `/api/accounts/claude-code/${ids[0]}`,
        headers: auth,
      });
      expect(del.json().secrets.claude).toHaveLength(1);
      const unknownBackend = await built.app.inject({
        method: 'GET',
        url: '/api/accounts/gemini',
        headers: auth,
      });
      expect(unknownBackend.statusCode).toBe(404);
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings sets the job autonomy prompt and refuses empty', async () => {
    const { built, auth } = await boot();
    try {
      const res = await built.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: auth,
        payload: { jobAutonomyPrompt: 'House rule.' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences.jobAutonomyPrompt).toBe('House rule.');
      const empty = await built.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: auth,
        payload: { jobAutonomyPrompt: '' },
      });
      expect(empty.statusCode).toBe(400);
      const after = await built.app.inject({ method: 'GET', url: '/api/settings', headers: auth });
      expect(after.json().preferences.jobAutonomyPrompt).toBe('House rule.');
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings sets the watch check-in prompt, defaults to the built-in, and refuses empty', async () => {
    const { built, auth } = await boot();
    try {
      const patch = (payload: object) =>
        built.app.inject({ method: 'PATCH', url: '/api/settings', headers: auth, payload });
      const before = await built.app.inject({ method: 'GET', url: '/api/settings', headers: auth });
      expect(before.json().preferences.watchCheckInPrompt).toBe(DEFAULT_WATCH_CHECK_IN_PROMPT);
      const res = await patch({ watchCheckInPrompt: 'Still alive?' });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences.watchCheckInPrompt).toBe('Still alive?');
      expect((await patch({ watchCheckInPrompt: '' })).statusCode).toBe(400);
      expect(before.json().preferences.watchCheckInMinutes).toBe(60);
      const mins = await patch({ watchCheckInMinutes: 15 });
      expect(mins.json().preferences.watchCheckInMinutes).toBe(15);
      expect((await patch({ watchCheckInMinutes: 0 })).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings sets the meeting models, transcription model and interval, and refuses bad values', async () => {
    const { built, auth } = await boot();
    try {
      const patch = (payload: object) =>
        built.app.inject({ method: 'PATCH', url: '/api/settings', headers: auth, payload });
      const before = await built.app.inject({ method: 'GET', url: '/api/settings', headers: auth });
      expect(before.json().preferences).toMatchObject({
        meetingAnalysisModel: 'claude-sonnet-5-5',
        meetingCleanupModel: 'claude-sonnet-5-5',
        meetingTranscriptionModel: '',
        meetingAnalyseSeconds: 45,
        meetingResearchModel: 'claude-sonnet-5-5',
        meetingResearchSeconds: 60,
      });
      const res = await patch({
        meetingAnalysisModel: 'claude-sonnet-5',
        meetingCleanupModel: 'claude-haiku-4-5-20251001',
        meetingTranscriptionModel: '/models/whisper/small.en',
        meetingAnalyseSeconds: 40,
        meetingResearchModel: 'claude-sonnet-5',
        meetingResearchSeconds: 120,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences).toMatchObject({
        meetingAnalysisModel: 'claude-sonnet-5',
        meetingTranscriptionModel: '/models/whisper/small.en',
        meetingAnalyseSeconds: 40,
      });
      expect((await patch({ meetingAnalysisModel: '' })).statusCode).toBe(400);
      expect((await patch({ meetingAnalyseSeconds: 4 })).statusCode).toBe(400);
      expect((await patch({ meetingAnalyseSeconds: 301 })).statusCode).toBe(400);
      expect((await patch({ meetingResearchSeconds: 14 })).statusCode).toBe(400);
      expect((await patch({ meetingResearchSeconds: 901 })).statusCode).toBe(400);
      expect((await patch({ meetingResearchModel: '' })).statusCode).toBe(400);
      expect((await patch({ meetingTranscriptionModel: '' })).statusCode).toBe(200);
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings sets the goal judge guidance, model and stringency, and refuses bad values', async () => {
    const { built, auth } = await boot();
    try {
      const patch = (payload: object) =>
        built.app.inject({ method: 'PATCH', url: '/api/settings', headers: auth, payload });
      const res = await patch({
        goalGuidance: 'Judge harshly.',
        goalModel: 'claude-sonnet-5',
        goalStringency: 3,
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences).toMatchObject({
        goalGuidance: 'Judge harshly.',
        goalModel: 'claude-sonnet-5',
        goalStringency: 3,
      });
      expect((await patch({ goalStringency: 4 })).statusCode).toBe(400);
      expect((await patch({ goalGuidance: '' })).statusCode).toBe(200);
      expect((await patch({ goalEvalPrompt: 'old' })).statusCode).toBe(400);
      expect((await patch({ goalModel: '' })).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings sets the small-job models and the speech-to-text engine, and refuses bad values', async () => {
    const { built, auth } = await boot();
    try {
      const patch = (payload: object) =>
        built.app.inject({ method: 'PATCH', url: '/api/settings', headers: auth, payload });
      const before = await built.app.inject({ method: 'GET', url: '/api/settings', headers: auth });
      expect(before.json().preferences).toMatchObject({
        smallJobModels: ['claude-haiku-5-5', 'claude-sonnet-5-5'],
        voiceConfig: { speechToText: 'groq' },
      });
      const voiceConfig = (before.json() as { preferences: { voiceConfig: object } }).preferences
        .voiceConfig;
      const res = await patch({
        smallJobModels: ['m1', 'm2'],
        voiceConfig: { ...voiceConfig, speechToText: 'parakeet' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences).toMatchObject({
        smallJobModels: ['m1', 'm2'],
        voiceConfig: { speechToText: 'parakeet' },
      });
      expect((await patch({ smallJobModels: [] })).statusCode).toBe(400);
      expect((await patch({ smallJobModels: ['m1', 'm1'] })).statusCode).toBe(400);
      // Never automatic, never off: always a named engine.
      expect(
        (await patch({ voiceConfig: { ...voiceConfig, speechToText: 'off' } })).statusCode,
      ).toBe(400);
      // An engine a newer app added is kept, not refused: hosts that know it use
      // it, and the others say to update (spec/03 § Forward compatibility).
      const newer = await patch({ voiceConfig: { ...voiceConfig, speechToText: 'future-stt' } });
      expect(newer.statusCode).toBe(200);
      expect(newer.json().preferences.voiceConfig.speechToText).toBe('future-stt');
      // The retired host-only setting is gone, not ignored.
      expect((await patch({ speechBackend: 'groq' })).statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });

  it('PATCH /api/settings writes a shared setting and sends it to an imported host', async () => {
    const { built, auth, link } = await boot();
    try {
      const seen: WireEvent[] = [];
      const original = link.sendTo.bind(link);
      link.sendTo = (hostId, surfaceId, event) => {
        original(hostId, surfaceId, event);
        seen.push(event);
      };
      link.addOnlineHost('d1');
      await new Promise((r) => setTimeout(r, 20));
      const res = await built.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: auth,
        payload: { questionExpirySeconds: 120 },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().preferences.questionExpirySeconds).toBe(120);
      const snap = seen.filter((e) => e.type === 'settings.snapshot').at(-1);
      expect(snap).toMatchObject({ settings: { questionExpirySeconds: 120 } });
      const bad = await built.app.inject({
        method: 'PATCH',
        url: '/api/settings',
        headers: auth,
        payload: { permissionModeDefault: 'yolo' },
      });
      expect(bad.statusCode).toBe(400);
    } finally {
      await built.app.close();
    }
  });
});

describe('provider key rechecks', () => {
  it('flags a saved key the provider has since revoked, and keeps the last verdict when it cannot be asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'patch-keycheck-'));
    try {
      let status = 200;
      let down = false;
      const broadcasts: string[] = [];
      const svc = new SharedSettingsService({
        hostName: (id) => id,
        hostGone: (id) => `${id} is offline`,
        dataDir: dir,
        keyStore: memoryKeyStore(dir),
        sendToHost: () => undefined,
        onlineHostIds: () => [],
        broadcast: (e) =>
          broadcasts.push(
            e.secrets.providerKeys.find((k) => k.id === 'groq')?.check?.status ?? 'none',
          ),
        keyCheckFetch: async () => {
          if (down) throw new Error('offline');
          return new Response('{}', { status });
        },
      });
      svc.setProviderKey('groq', GROQ);
      expect(svc.secretsSummary().providerKeys.find((k) => k.id === 'groq')).not.toHaveProperty(
        'check',
      );
      await svc.checkProviderKey('groq');
      expect(svc.secretsSummary().providerKeys.find((k) => k.id === 'groq')?.check?.status).toBe(
        'ok',
      );

      down = true;
      await svc.recheckProviderKeys();
      expect(svc.secretsSummary().providerKeys.find((k) => k.id === 'groq')?.check?.status).toBe(
        'ok',
      );

      down = false;
      status = 401;
      await svc.recheckProviderKeys();
      expect(svc.secretsSummary().providerKeys.find((k) => k.id === 'groq')?.check?.status).toBe(
        'rejected',
      );
      expect(broadcasts.at(-1)).toBe('rejected');

      svc.revokeProviderKey('groq');
      expect(await svc.checkProviderKey('groq')).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
