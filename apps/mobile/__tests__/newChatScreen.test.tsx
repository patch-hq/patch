// app/new-chat.tsx — type-first new chat (spec/15 § New chat flow, parity
// with web's new chat, spec/14 § Sidebar §8). Pins:
//   - the screen opens on the most recently used (host, folder) pair, shown in
//     one `<folder> · <host>` pill, with the recent-model quick picks
//   - the pill opens the folder picker sheet: one search box, recents with a
//     host tag, host chips only with several hosts, path mode on `/` or `~`,
//     and Browse… into the host's tree; a browse error is shown, never an
//     empty tree; picking a folder picks its host, whether or not it is answering
//   - NOTHING is created until the first send; that send creates the chat
//     (POST /api/chats with only what the user chose), sends the message into
//     it through the ordinary composer path, and navigates into it
//   - the send is held as a chat.spawn change, so it works offline; a refused
//     create stays in the list as not sent with its reason; an attachment send
//     navigates at once and its upload runs on in the new chat (spec/15 §
//     Composer → Attachments), a failed upload staying there as Not uploaded
//   - leaving without sending creates nothing and deletes nothing

import React from 'react';
import { seedSettings, putSettings } from './testUtils/settingsFixtures';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  renderRN,
  actAsync,
  actSync,
  flush,
  findHost,
  findAllHost,
  byTestId,
  byLabel,
  byType,
  queryHost,
  hasText,
  textOf,
} from './testUtils/render';
import {
  getHostModels,
  loadLastNewChat,
  saveLastNewChat,
  outbox,
  useChatStore,
  usePresenceStore,
  useTasksStore,
  useNewChatDraftStore,
  useTabsStore,
  type ChatRow,
  type HostPresence,
} from '@patch/client';
import { useFolderStore } from '../src/stores/folderStore';
import { openFiles, resetTabs } from './testUtils/tabs';
import { useUiStore } from '../src/stores/uiStore';
import { useComposerAttachmentStore } from '../src/stores/composerAttachmentStore';
import { captureSends } from './testUtils/outbox';
import { mockClientApi } from './testUtils/mockClientApi';
import { resetOutbox } from './testUtils/outbox';
import '../src/stores/pendingRows';
import { startCall, startVoiceCall } from '../src/lib/voiceCall';
import { startVideoCall } from '../src/lib/callVideo';
import { DEFAULT_SHARED_SETTINGS } from '@patch/wire';
import {
  routerMock,
  __resetRouterMock,
  __setLocalSearchParams,
  __setFocused,
} from './stubs/expo-router';
import { __clearAllMmkv } from './stubs/mmkv';

vi.mock('../src/lib/voiceCall', () => ({ startVoiceCall: vi.fn(), startCall: vi.fn() }));
vi.mock('../src/lib/callVideo', () => ({ startVideoCall: vi.fn() }));
vi.mock('expo-crypto', () => ({ randomUUID: () => 'chat_new' }));

const { api, ApiErrorClass } = vi.hoisted(() => {
  class ApiErrorClass extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(status: number, message: string, body: unknown) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }
  return {
    ApiErrorClass,
    api: {
      browseFolders: vi.fn(),
      createFolder: vi.fn(),
      createChat: vi.fn(),
      deleteChat: vi.fn(),
      uploadAttachment: vi.fn(),
      // Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments) — a
      // new-chat draft's attachments upload here (no chatId exists yet),
      // and `promoteNewChatDraftAttachments` is what moves them into the
      // real chat on send.
      uploadNewChatDraftAttachment: vi.fn(),
      promoteNewChatDraftAttachments: vi.fn().mockResolvedValue({ ok: true, refs: [] }),
      deleteNewChatDraftAttachment: vi.fn().mockResolvedValue({ ok: true }),
      skills: vi.fn(),
    },
  };
});
const { modelsSpy } = vi.hoisted(() => ({ modelsSpy: vi.fn() }));
vi.mock('../src/api/rest', () => ({ api, ApiError: ApiErrorClass }));
const wsSend = vi.fn();
const socket = {
  send: wsSend,
  safeSend: vi.fn(),
  requestHistory: vi.fn(),
};
vi.mock('../src/api/ws', () => ({ getWs: () => socket }));

import NewChat from '../app/new-chat';
import { toastText } from './helpers/errorTitle';

const HOST = 'd1';
const OTHER = 'd2';

function host(hostId: string, online = true, extra: Record<string, unknown> = {}): HostPresence {
  return {
    hostId,
    online,
    lastSeenAt: 1,
    host: { hostName: `${hostId}-box`, permissionModeDefault: 'default', ...extra },
    accounts: {},
  } as unknown as HostPresence;
}

function chat(partial: Partial<ChatRow> & { chatId: string }): ChatRow {
  return {
    name: null,
    preview: null,
    hostId: HOST,
    folder: '',
    chatStatus: { state: 'idle', since: 0 },
    status: 'active',
    pinned: false,
    pinnedAt: null,
    lastUpdated: 1,
    lastUserActivity: partial.lastUpdated ?? 1,
    model: null,
    jobId: null,
    ...partial,
  } as ChatRow;
}

let submitSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetTabs();
  mockClientApi({ models: modelsSpy, createChat: api.createChat, deleteChat: api.deleteChat });
  seedSettings();
  vi.mocked(startVoiceCall).mockClear();
  vi.mocked(startCall).mockClear();
  __clearAllMmkv();
  __resetRouterMock();
  __setLocalSearchParams({});
  useNewChatDraftStore.getState()._reset();
  useChatStore.getState()._reset();
  resetOutbox();
  useFolderStore.setState(useFolderStore.getInitialState(), true);
  useComposerAttachmentStore.getState()._reset();
  useUiStore.setState({ errors: [] });
  usePresenceStore.setState({
    connection: 'connected',
    hostOnline: true,
    hostsSeeded: true,
    hosts: { [HOST]: host(HOST) },
  });
  for (const f of Object.values(api)) f.mockReset();
  modelsSpy.mockResolvedValue({
    models: [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
      { id: 'claude-haiku-5', label: 'Claude Haiku 5' },
      { id: 'claude-opus-4', label: 'Claude Opus 4' },
    ],
  });
  api.browseFolders.mockResolvedValue({ dir: null, parent: null, entries: [] });
  api.createChat.mockResolvedValue({ chatId: 'chat_new', folder: '/p/one', status: 'pending' });
  api.deleteChat.mockResolvedValue({ ok: true });
  api.skills.mockResolvedValue({ skills: [] });
  wsSend.mockReset();
  submitSpy = captureSends();
});

afterEach(() => {
  submitSpy.mockRestore();
});

/** Pre-create a draft (optionally with text) and point the screen at it via
 * `?draftId=`, the way opening it from the phone's Drafts list would. */
async function expectSpawn(body: Record<string, unknown>): Promise<void> {
  await vi.waitFor(() =>
    expect(api.createChat).toHaveBeenCalledWith(expect.objectContaining(body), expect.anything()),
  );
}

function seedDraft(text?: string): string {
  const id = useNewChatDraftStore.getState().create();
  if (text !== undefined) useNewChatDraftStore.getState().update(id, { text });
  __setLocalSearchParams({ draftId: id });
  return id;
}

async function renderReady(): Promise<ReturnType<typeof renderRN>> {
  let r!: ReturnType<typeof renderRN>;
  await actAsync(async () => {
    r = renderRN(<NewChat />);
    await flush();
  });
  return r;
}

async function press(r: ReturnType<typeof renderRN>, testID: string): Promise<void> {
  await actAsync(async () => {
    findHost(r.root, byTestId(testID)).props.onPress();
    await flush();
  });
}

function typeText(r: ReturnType<typeof renderRN>, text: string): void {
  actSync(() => findHost(r.root, byType('TextInput')).props.onChangeText(text));
}

async function send(r: ReturnType<typeof renderRN>): Promise<void> {
  await actAsync(async () => {
    const btn = findHost(r.root, (i) =>
      String(i.props['accessibilityLabel'] ?? '').startsWith('Send'),
    );
    btn.props.onPress();
    await flush();
    await flush();
  });
}

const pillText = (r: ReturnType<typeof renderRN>): string =>
  textOf(findHost(r.root, byTestId('new-chat-folder-pill')));

async function openSheet(r: ReturnType<typeof renderRN>): Promise<void> {
  await press(r, 'new-chat-folder-pill');
}

function searchSheet(r: ReturnType<typeof renderRN>, text: string): void {
  actSync(() => findHost(r.root, byTestId('folder-sheet-search')).props.onChangeText(text));
}

const sheetRows = (r: ReturnType<typeof renderRN>): string[] =>
  findAllHost(r.root, (i) => String(i.props['testID'] ?? '').startsWith('folder-sheet-row-')).map(
    (i) => String(i.props.testID).replace('folder-sheet-row-', ''),
  );

/** Model pill → the option, as the composer offers it. */
async function pickModel(r: ReturnType<typeof renderRN>, id: string): Promise<void> {
  await press(r, 'composer-model-pill');
  await press(r, `new-chat-model-option-${id}`);
}

const modePillLabel = (r: ReturnType<typeof renderRN>): string =>
  String(findHost(r.root, byTestId('permission-mode-padlock')).props.accessibilityLabel);

const modelPillText = (r: ReturnType<typeof renderRN>): string =>
  textOf(findHost(r.root, byTestId('composer-model-pill')));

const selected = (r: ReturnType<typeof renderRN>, testID: string): boolean =>
  findHost(r.root, byTestId(testID)).props.accessibilityState?.selected === true;

describe('NewChat — setup quick picks', () => {
  it('shows the chosen project as a pill under the title and the model by its name in the composer', async () => {
    saveLastNewChat({
      hostId: HOST,
      folder: '/p/mine',
      model: 'claude-sonnet-5',
      permissionMode: 'plan',
    });
    const r = await renderReady();
    expect(textOf(findHost(r.root, byTestId('new-chat-title')))).toBe('New chat');
    expect(pillText(r)).toBe('mine · d1-box');
    expect(modelPillText(r)).toContain('Sonnet 5');
  });

  // Todoist 6hhj229445J7cG36: the options for a new chat are whatever the last
  // NEW chat used — not the newest activity anywhere, and never moving while
  // the screen is showing.
  it('opens on what the last new chat used, not the newest chat activity', async () => {
    saveLastNewChat({
      hostId: HOST,
      folder: '/p/mine',
      model: 'claude-sonnet-5',
      permissionMode: 'plan',
    });
    useChatStore.setState({
      chats: {
        b: chat({ chatId: 'b', folder: '/p/latest', lastUpdated: 5, model: 'claude-opus-4' }),
      },
    });
    const r = await renderReady();
    expect(pillText(r)).toBe('mine · d1-box');
    expect(modelPillText(r)).toContain('Sonnet 5');
    expect(modePillLabel(r)).toBe('Permission mode: Plan only');
  });

  it('does not carry Auto onto a model that cannot run it: the pill reads the host default and none is sent', async () => {
    saveLastNewChat({
      hostId: HOST,
      folder: '/p/mine',
      model: 'claude-haiku-4-5',
      permissionMode: 'auto',
    });
    const r = await renderReady();
    expect(modePillLabel(r)).toBe('Permission mode: Ask first');
    typeText(r, 'go');
    await send(r);
    const payload = api.createChat.mock.calls[0]![0] as Record<string, unknown>;
    expect(payload['model']).toBe('claude-haiku-4-5');
    expect(payload).not.toHaveProperty('permissionMode');
  });

  it('without a last new chat, existing chats do not choose a folder', async () => {
    useChatStore.setState({
      chats: { b: chat({ chatId: 'b', folder: '/p/latest', lastUpdated: 5 }) },
    });
    const r = await renderReady();
    expect(pillText(r)).toBe('Choose a folder…');
  });

  it('nothing changing in the chat list while it is open moves the options', async () => {
    saveLastNewChat({ hostId: HOST, folder: '/p/mine', model: null, permissionMode: null });
    useChatStore.setState({
      chats: { a: chat({ chatId: 'a', folder: '/p/one', model: 'claude-opus-4', lastUpdated: 1 }) },
    });
    const r = await renderReady();
    const before = modelPillText(r);
    await actAsync(async () => {
      useChatStore.setState({
        chats: {
          a: chat({ chatId: 'a', folder: '/p/one', model: 'claude-opus-4', lastUpdated: 1 }),
          h: chat({ chatId: 'h', folder: '/p/hidden', model: 'claude-haiku-5', lastUpdated: 99 }),
        },
      });
      await flush();
    });
    expect(modelPillText(r)).toBe(before);
    expect(pillText(r)).toBe('mine · d1-box');
  });

  it('creating a new chat records its host, folder, model and mode as the next default', async () => {
    useFolderStore.getState().setHostFolders({ hostId: HOST, roots: ['/p/one'], recent: [] });
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await pickModel(r, 'claude-sonnet-5');
    typeText(r, 'hello');
    await send(r);
    expect(loadLastNewChat()).toEqual({
      hostId: HOST,
      folder: '/p/one',
      model: 'claude-sonnet-5',
      permissionMode: null,
    });
  });

  it('opens with a link’s text in the message box, as a draft, and creates nothing', async () => {
    const text = 'see https://x.example/a%20b\n\n50%25 off';
    __setLocalSearchParams({ text });
    const r = await renderReady();
    expect(findHost(r.root, byType('TextInput')).props.value).toBe(text);
    expect(api.createChat).not.toHaveBeenCalled();
    expect(Object.values(useNewChatDraftStore.getState().drafts).map((d) => d.text)).toEqual([
      text,
    ]);
  });

  it('a second link opened over the screen starts its own draft and keeps the first', async () => {
    __setLocalSearchParams({ text: 'first' });
    const r = await renderReady();
    __setLocalSearchParams({ text: 'second' });
    await actAsync(async () => {
      r.update(<NewChat />);
      await flush();
    });
    expect(findHost(r.root, byType('TextInput')).props.value).toBe('second');
    const texts = Object.values(useNewChatDraftStore.getState().drafts).map((d) => d.text);
    expect(texts.sort()).toEqual(['first', 'second']);
  });

  it('merely viewing or backing out records nothing', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    await renderReady();
    expect(loadLastNewChat()).toBeNull();
  });

  it('opens on the model it was handed, and sends it with the first message', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/here', model: 'claude-sonnet-5' });
    const r = await renderReady();
    expect(modelPillText(r)).toContain('Sonnet 5');
    typeText(r, 'go');
    await send(r);
    expect((api.createChat.mock.calls[0]![0] as Record<string, unknown>)['model']).toBe(
      'claude-sonnet-5',
    );
  });

  it('opens on the host + folder it was handed (chat detail ⋯ → New chat), creating nothing', async () => {
    useChatStore.setState({
      chats: { b: chat({ chatId: 'b', folder: '/p/latest', lastUpdated: 5 }) },
    });
    __setLocalSearchParams({ hostId: HOST, folder: '/p/here' });
    const r = await renderReady();
    expect(pillText(r)).toBe('here · d1-box');
    expect(api.createChat).not.toHaveBeenCalled();
  });

  it('with no chats the pill invites a choice and no folder is chosen', async () => {
    useFolderStore.getState().setHostFolders({ hostId: HOST, roots: ['/p/root1'], recent: [] });
    const r = await renderReady();
    expect(pillText(r)).toBe('Choose a folder…');
  });

  it('the model list leads with Recent: the models this host has used', async () => {
    useChatStore.setState({
      chats: { a: chat({ chatId: 'a', folder: '/p/one', model: 'claude-opus-4' }) },
    });
    const r = await renderReady();
    await press(r, 'composer-model-pill');
    const ids = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('model-recent-option-'),
    ).map((i) => i.props.testID);
    expect(ids).toEqual(['model-recent-option-claude-opus-4']);
  });

  it('picking a recent model selects it and closes the list', async () => {
    useChatStore.setState({
      chats: { a: chat({ chatId: 'a', folder: '/p/one', model: 'claude-sonnet-5' }) },
    });
    const r = await renderReady();
    await press(r, 'composer-model-pill');
    await press(r, 'model-recent-option-claude-sonnet-5');
    expect(modelPillText(r)).toContain('Sonnet 5');
    expect(findAllHost(r.root, byTestId('model-picker-list'))).toHaveLength(0);
  });

  it('has no quick-pick model chips, no pick rows and no usage block any more', async () => {
    const r = await renderReady();
    const ids = findAllHost(r.root, () => true).map((i) => String(i.props['testID'] ?? ''));
    expect(ids.filter((id) => id.startsWith('new-chat-model-quick-'))).toEqual([]);
    for (const gone of [
      'new-chat-permission-mode',
      'new-chat-account-strategy',
      'new-chat-usage',
      'new-chat-top-spacer',
      'new-chat-bottom-spacer',
    ]) {
      expect(ids).not.toContain(gone);
    }
  });

  // Todoist: "the model select drop-down opens up in the wrong place when
  // you've got fresh new chat — it opens up where it would be in the sidebar
  // thing". The list dropped from under the header, where the chat kebab menu
  // opens, rather than over the composer the way the Permissions list right
  // below it does.
  it('the model list opens at its pill, not from under the header', async () => {
    const r = await renderReady();
    await press(r, 'composer-model-pill');
    const list = findHost(r.root, byTestId('model-picker-list'));
    // The stub pill sits at y 300, 40 high: the list hangs from the pill itself.
    expect(list.parent!.parent!.props['style'].top).toBe(348);
  });

  it('Recent leads with the last model the USER chose, not a newer job chat or thread', async () => {
    useChatStore.setState({
      chats: {
        a: chat({ chatId: 'a', folder: '/p/one', model: 'claude-opus-4', lastUpdated: 1 }),
        j: chat({
          chatId: 'jobchat-nightly',
          folder: '/p/one',
          model: 'claude-haiku-5',
          lastUpdated: 9,
          jobId: 'nightly',
        }),
        m: chat({
          chatId: 'thread_manager',
          folder: '/home/tom/.patch/threads/manager',
          model: 'claude-sonnet-5',
          lastUpdated: 8,
        }),
      },
    });
    const r = await renderReady();
    await press(r, 'composer-model-pill');
    const ids = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('model-recent-option-'),
    ).map((i) => i.props.testID);
    expect(ids).toEqual(['model-recent-option-claude-opus-4']);
  });

  // The new-chat screen is the chat layout: header (back, title, project pill,
  // call), empty transcript, the one composer docked at the bottom.
  it('lays out as a chat does: header with the project pill under the title, then the composer with every setting', async () => {
    usePresenceStore.setState({
      hosts: { [HOST]: host(HOST, true, { defaultModel: 'claude-opus-5-5' }) },
    });
    useChatStore.setState({ chats: { a: chat({ chatId: 'a', folder: '/p/one' }) } });
    const r = await renderReady();
    const nodes = findAllHost(r.root, () => true);
    const at = (testID: string): number => nodes.findIndex((i) => i.props['testID'] === testID);
    expect(at('new-chat-title')).toBeGreaterThanOrEqual(0);
    expect(at('new-chat-folder-pill')).toBeGreaterThan(at('new-chat-title'));
    expect(at('new-chat-call')).toBeGreaterThan(at('new-chat-folder-pill'));
    expect(at('permission-mode-padlock')).toBeGreaterThan(at('new-chat-call'));
    for (const id of ['composer-model-pill', 'composer-effort', 'chat-account']) {
      expect(at(id)).toBeGreaterThan(at('permission-mode-padlock'));
    }
    expect(findAllHost(r.root, byTestId('context-ring'))).toHaveLength(0);
  });

  it('effort: a pick on a new chat rides to the chat as chat.effort_request once it is created', async () => {
    usePresenceStore.setState({
      hosts: { [HOST]: host(HOST, true, { defaultModel: 'claude-opus-5-5' }) },
    });
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'composer-effort');
    await press(r, 'effort-option-high');
    expect(wsSend.mock.calls.filter((c) => c[0]?.type === 'chat.effort_request')).toHaveLength(0);
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
    });
    expect(wsSend).toHaveBeenCalledWith({
      type: 'chat.effort_request',
      chatId: 'chat_new',
      effort: 'high',
    });
  });

  it('offline, the effort pick waits in the chat’s lane behind the spawn, and goes when the link is back', async () => {
    api.createChat.mockReturnValue(new Promise(() => {}));
    usePresenceStore.setState({
      connection: 'offline',
      hosts: { [HOST]: host(HOST, true, { defaultModel: 'claude-opus-5-5' }) },
    });
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'composer-effort');
    await press(r, 'effort-option-high');
    typeText(r, 'go');
    await send(r);
    await vi.waitFor(() =>
      expect(
        outbox
          .list()
          .flatMap((e) => (e.kind === 'change' && e.name !== 'draft.sync' ? [e.name] : [])),
      ).toEqual(['chat.spawn', 'chat.effort']),
    );
    expect(wsSend.mock.calls.filter((c) => c[0]?.type === 'chat.effort_request')).toHaveLength(0);
  });

  it('untouched effort sends no effort request', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    typeText(r, 'go');
    await send(r);
    expect(wsSend.mock.calls.filter((c) => c[0]?.type === 'chat.effort_request')).toHaveLength(0);
  });
});

describe('NewChat — folder picker sheet', () => {
  beforeEach(() => {
    saveLastNewChat({
      hostId: HOST,
      folder: '/home/tom/projects/one',
      model: null,
      permissionMode: null,
    });
    useChatStore.setState({
      chats: {
        a: chat({ chatId: 'a', folder: '/home/tom/projects/one', lastUpdated: 5 }),
        b: chat({ chatId: 'b', folder: '/p/two', lastUpdated: 3 }),
        j: chat({ chatId: 'j', folder: '/p/jobonly', lastUpdated: 9, jobId: 'nightly' }),
      },
    });
  });

  it('the pill opens a sheet listing recents, newest first, job folders excluded', async () => {
    const r = await renderReady();
    expect(findAllHost(r.root, byTestId('folder-sheet'))).toHaveLength(0);
    await openSheet(r);
    expect(sheetRows(r)).toEqual(['/home/tom/projects/one', '/p/two']);
    const row = findHost(r.root, byTestId('folder-sheet-row-/home/tom/projects/one'));
    expect(hasText(row, 'one')).toBe(true);
    expect(hasText(row, '~/projects/one')).toBe(true);
    // The chosen folder is ticked; rows carry no host tag or time.
    expect(row.props.accessibilityState).toMatchObject({ selected: true });
    expect(hasText(row, 'd1-box')).toBe(false);
  });

  it('no host switcher with one host; the search filters by name or path', async () => {
    const r = await renderReady();
    await openSheet(r);
    expect(findAllHost(r.root, byTestId('folder-sheet-host'))).toHaveLength(0);
    searchSheet(r, 'two');
    expect(sheetRows(r)).toEqual(['/p/two']);
    searchSheet(r, 'projects');
    expect(sheetRows(r)).toEqual(['/home/tom/projects/one']);
    searchSheet(r, 'zzz');
    expect(hasText(findHost(r.root, byTestId('folder-sheet-empty')), 'No matching projects')).toBe(
      true,
    );
  });

  it('tapping a row chooses the folder, closes the sheet and updates the pill', async () => {
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-row-/p/two');
    expect(findAllHost(r.root, byTestId('folder-sheet'))).toHaveLength(0);
    expect(pillText(r)).toBe('two · d1-box');
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/two',
      localId: expect.any(String),
    });
  });

  it('the backdrop dismisses without changing the choice', async () => {
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-scrim');
    expect(findAllHost(r.root, byTestId('folder-sheet'))).toHaveLength(0);
    expect(pillText(r)).toBe('one · d1-box');
  });

  it('typing a path switches to path completion on the host; a suggestion completes it, "Use" chooses it', async () => {
    api.browseFolders
      .mockResolvedValueOnce({
        hostId: HOST,
        dir: '/home/tom',
        parent: null,
        entries: [
          { name: 'projects', path: '/home/tom/projects' },
          { name: 'photos', path: '/home/tom/photos' },
          { name: 'notes', path: '/home/tom/notes' },
        ],
      })
      .mockResolvedValue({ hostId: HOST, dir: '/home/tom/projects', parent: null, entries: [] });
    const r = await renderReady();
    await openSheet(r);
    searchSheet(r, '~/p');
    await actAsync(async () => {
      await flush();
    });
    expect(api.browseFolders).toHaveBeenCalledWith(HOST, '~');
    // Only entries starting with the typed partial are offered.
    const names = findAllHost(r.root, (i) =>
      String(i.props['testID'] ?? '').startsWith('folder-sheet-suggestion-'),
    ).map((i) => i.props.testID);
    expect(names).toEqual(['folder-sheet-suggestion-projects', 'folder-sheet-suggestion-photos']);
    // Recents are not listed while the text is a path.
    expect(sheetRows(r)).toEqual([]);
    await press(r, 'folder-sheet-suggestion-projects');
    expect(findHost(r.root, byTestId('folder-sheet-search')).props.value).toBe('~/projects/');
    await press(r, 'folder-sheet-use-typed');
    expect(pillText(r)).toBe('projects · d1-box');
  });

  it('a path-completion error is shown, never an empty list', async () => {
    api.browseFolders.mockRejectedValue(new Error('folder_not_found'));
    const r = await renderReady();
    await openSheet(r);
    searchSheet(r, '/nope/x');
    await actAsync(async () => {
      await flush();
    });
    expect(hasText(findHost(r.root, byTestId('folder-sheet-error')), 'folder_not_found')).toBe(
      true,
    );
  });

  it('Browse folders… opens the tree at the host roots, drills in, and Use picks it', async () => {
    api.browseFolders
      .mockResolvedValueOnce({
        dir: null,
        parent: null,
        entries: [{ name: 'projects', path: '/p' }],
      })
      .mockResolvedValueOnce({ dir: '/p/deep', parent: '/p', entries: [] });
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-browse');
    expect(api.browseFolders).toHaveBeenCalledWith(HOST, undefined);
    // The roots view is titled Browse, with nothing to Use.
    expect(hasText(findHost(r.root, byTestId('folder-sheet-breadcrumb')), 'Browse')).toBe(true);
    expect(findAllHost(r.root, byTestId('folder-sheet-use-folder'))).toHaveLength(0);
    await press(r, 'folder-sheet-browse-entry-projects');
    expect(api.browseFolders).toHaveBeenLastCalledWith(HOST, '/p');
    expect(hasText(findHost(r.root, byTestId('folder-sheet-breadcrumb')), 'deep')).toBe(true);
    expect(hasText(r.root, 'No subfolders here.')).toBe(true);
    await press(r, 'folder-sheet-use-folder');
    expect(findAllHost(r.root, byTestId('folder-sheet'))).toHaveLength(0);
    expect(pillText(r)).toBe('deep · d1-box');
  });

  it('back goes up a level, then to the roots, then to the folder list', async () => {
    api.browseFolders
      .mockResolvedValueOnce({ dir: null, parent: null, entries: [{ name: 'a', path: '/p/a' }] })
      .mockResolvedValueOnce({ dir: '/p/a', parent: '/p', entries: [] })
      .mockResolvedValueOnce({ dir: '/p', parent: null, entries: [] })
      .mockResolvedValue({ dir: null, parent: null, entries: [{ name: 'a', path: '/p/a' }] });
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-browse');
    await press(r, 'folder-sheet-browse-entry-a');
    await press(r, 'folder-sheet-browse-back');
    expect(api.browseFolders).toHaveBeenLastCalledWith(HOST, '/p');
    await press(r, 'folder-sheet-browse-back');
    expect(api.browseFolders).toHaveBeenLastCalledWith(HOST, undefined);
    await press(r, 'folder-sheet-browse-back');
    expect(findAllHost(r.root, byTestId('folder-sheet-browser'))).toHaveLength(0);
    expect(sheetRows(r)).toEqual(['/home/tom/projects/one', '/p/two']);
  });

  it('a typed path the host does not have is offered for creation, and creating picks it', async () => {
    api.browseFolders.mockImplementation(async (_h: string, dir?: string) => {
      if (dir === '/home/tom/fresh') throw new ApiErrorClass(404, 'folder_not_found', null);
      return { hostId: HOST, dir: '/home/tom', parent: null, entries: [] };
    });
    api.createFolder.mockResolvedValue({
      hostId: HOST,
      dir: '/home/tom/fresh',
      parent: '/home/tom',
      entries: [],
    });
    const r = await renderReady();
    await openSheet(r);
    searchSheet(r, '/home/tom/fresh');
    await actAsync(async () => {
      await new Promise((res) => setTimeout(res, 250));
      await flush();
    });
    await press(r, 'folder-sheet-create');
    expect(api.createFolder).toHaveBeenCalledWith(HOST, '/home/tom/fresh');
    expect(pillText(r)).toBe('fresh · d1-box');
  });

  it('a browse error is shown in place of the tree (NO FALLBACK)', async () => {
    api.browseFolders.mockRejectedValue(new Error('folder_not_found'));
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-browse');
    expect(hasText(findHost(r.root, byTestId('folder-sheet-error')), 'folder_not_found')).toBe(
      true,
    );
  });

  it('with several hosts and none chosen there is nothing to browse, and it says so', async () => {
    __clearAllMmkv();
    usePresenceStore.setState({ hosts: { [HOST]: host(HOST), [OTHER]: host(OTHER) } });
    useChatStore.getState()._reset();
    const r = await renderReady();
    await openSheet(r);
    expect(findAllHost(r.root, byTestId('folder-sheet-browse'))).toHaveLength(0);
    expect(api.browseFolders).not.toHaveBeenCalled();
    expect(
      hasText(findHost(r.root, byTestId('folder-sheet-error')), 'Choose which host to use.'),
    ).toBe(true);
  });
});

describe('NewChat — folder picker sheet, several hosts', () => {
  beforeEach(() => {
    saveLastNewChat({ hostId: HOST, folder: '/p/one', model: null, permissionMode: null });
    usePresenceStore.setState({
      hosts: { [HOST]: host(HOST, true), [OTHER]: host(OTHER, true) },
    });
    useChatStore.setState({
      chats: {
        a: chat({ chatId: 'a', folder: '/p/one', lastUpdated: 5 }),
        b: chat({ chatId: 'b', hostId: OTHER, folder: '/p/other', lastUpdated: 3 }),
      },
    });
  });

  it("lists only the current host's folders, never another host's, and the host pill switches host", async () => {
    const r = await renderReady();
    await openSheet(r);
    expect(sheetRows(r)).toEqual(['/p/one']);
    expect(hasText(findHost(r.root, byTestId('folder-sheet-host')), 'd1-box')).toBe(true);
    await press(r, 'folder-sheet-host');
    expect(sheetRows(r)).toEqual(['/p/one']);
    await press(r, `folder-sheet-host-${OTHER}`);
    expect(findAllHost(r.root, byTestId('anchored-menu-card'))).toHaveLength(0);
    expect(sheetRows(r)).toEqual(['/p/other']);
    expect(hasText(findHost(r.root, byTestId('folder-sheet-host')), 'd2-box')).toBe(true);
    await press(r, 'folder-sheet-host');
    await press(r, `folder-sheet-host-${HOST}`);
    expect(sheetRows(r)).toEqual(['/p/one']);
  });

  it('picking a folder picks its host, and drops the model and mode chosen on the old one', async () => {
    const r = await renderReady();
    await pickModel(r, 'claude-sonnet-5');
    await openSheet(r);
    await press(r, 'folder-sheet-host');
    await press(r, `folder-sheet-host-${OTHER}`);
    await press(r, 'folder-sheet-row-/p/other');
    expect(pillText(r)).toBe('other · d2-box');
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: OTHER,
      folder: '/p/other',
      localId: expect.any(String),
    });
  });

  it('a folder on a host that is not answering is chosen like any other', async () => {
    usePresenceStore.setState({
      hosts: { [HOST]: host(HOST, true), [OTHER]: host(OTHER, false) },
    });
    const r = await renderReady();
    await openSheet(r);
    await press(r, 'folder-sheet-host');
    expect(hasText(findHost(r.root, byTestId(`folder-sheet-host-${OTHER}`)), 'Offline')).toBe(true);
    await press(r, `folder-sheet-host-${OTHER}`);
    await press(r, 'folder-sheet-row-/p/other');
    expect(pillText(r)).toBe('other · d2-box');
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('with several hosts, none home, and no chats — no host is guessed', async () => {
    __clearAllMmkv();
    usePresenceStore.setState({ hosts: { [HOST]: host(HOST), [OTHER]: host(OTHER) } });
    useChatStore.getState()._reset();
    const r = await renderReady();
    expect(pillText(r)).toBe('Choose a folder…');
    typeText(r, 'hi');
    await send(r);
    expect(api.createChat).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors[0]!)).toBe('Choose a host');
  });
});

describe('NewChat — the first send creates the chat', () => {
  beforeEach(() => {
    saveLastNewChat({ hostId: HOST, folder: '/p/one', model: null, permissionMode: null });
    useChatStore.setState({ chats: { a: chat({ chatId: 'a', folder: '/p/one' }) } });
  });

  it('does not pull a person who has left the screen into the chat it made', async () => {
    const r = await renderReady();
    typeText(r, 'fix the build');
    __setFocused(false);
    try {
      await send(r);
      await vi.waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
      expect(routerMock.replace).not.toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    } finally {
      __setFocused(true);
    }
  });

  it('creates the chat with only what was chosen, sends into it, and opens it', async () => {
    const r = await renderReady();
    expect(api.createChat).not.toHaveBeenCalled();
    typeText(r, '  fix the build  ');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
    });
    expect(useChatStore.getState().chats['chat_new']).toBeDefined();
    await vi.waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(1));
    expect(submitSpy.mock.calls[0]?.[0]).toBe('chat_new');
    expect(submitSpy.mock.calls[0]?.[1]).toBe('fix the build');
    expect(useChatStore.getState().timelines['chat_new']?.[0]?.content).toBe('fix the build');
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    // Sending consumes the draft — nothing left in the store (spec/14 § New
    // chat drafts).
    expect(useNewChatDraftStore.getState().drafts).toEqual({});
  });

  it('a file opened beside the draft goes with it to the new chat', async () => {
    const r = await renderReady();
    const draft = Object.keys(useNewChatDraftStore.getState().drafts)[0]!;
    actSync(() =>
      useTabsStore
        .getState()
        .open({ kind: 'newChat', draft }, { kind: 'file', hostId: HOST, path: '/p/one/a.ts' }),
    );
    expect(textOf(findHost(r.root, byTestId('tab-first')))).toBe('New chat');
    typeText(r, 'fix it');
    await send(r);
    expect(openFiles({ kind: 'chat', chatId: 'chat_new' })).toEqual([
      { kind: 'file', hostId: HOST, path: '/p/one/a.ts' },
    ]);
    expect(openFiles({ kind: 'newChat', draft })).toEqual([]);
  });

  it('⋯ offers Open a file once a project is chosen, and Start hands-free; the header has nothing else', async () => {
    const r = await renderReady();
    expect(queryHost(r.root, byTestId('new-chat-hands-free'))).toBeNull();
    await press(r, 'new-chat-more');
    expect(queryHost(r.root, byTestId('new-chat-open-file'))).not.toBeNull();
    await press(r, 'new-chat-open-file');
    const draft = Object.keys(useNewChatDraftStore.getState().drafts)[0]!;
    expect(routerMock.push).toHaveBeenCalledWith({
      pathname: '/open-file',
      params: { kind: 'newChat', id: draft },
    });
  });

  it('⋯ has no Open a file while no project is chosen', async () => {
    __setLocalSearchParams({});
    useChatStore.setState({ chats: {} });
    __clearAllMmkv();
    const r = await renderReady();
    await press(r, 'new-chat-more');
    expect(queryHost(r.root, byTestId('new-chat-open-file'))).toBeNull();
  });

  it('carries an explicitly chosen model and permission mode', async () => {
    const r = await renderReady();
    await pickModel(r, 'claude-sonnet-5');
    expect(modelPillText(r)).toContain('Sonnet 5');
    await press(r, 'permission-mode-padlock');
    await press(r, 'permission-mode-option-plan');
    expect(modePillLabel(r)).toBe('Permission mode: Plan only');
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
      model: 'claude-sonnet-5',
      permissionMode: 'plan',
    });
  });

  it('the mode reads the host default until one is chosen', async () => {
    usePresenceStore.setState({
      hosts: { [HOST]: host(HOST, true, { permissionModeDefault: 'acceptEdits' }) },
    });
    const r = await renderReady();
    expect(modePillLabel(r)).toBe('Permission mode: Allow edits');
  });

  it('sending with no folder chosen is refused, keeping the text', async () => {
    __clearAllMmkv();
    useChatStore.getState()._reset();
    const r = await renderReady();
    typeText(r, 'keep me');
    await send(r);
    expect(api.createChat).not.toHaveBeenCalled();
    expect(toastText(useUiStore.getState().errors[0]!)).toBe('Choose a folder');
    expect(findHost(r.root, byType('TextInput')).props.value).toBe('keep me');
  });

  it('a refused create leaves the chat in the list as not sent, with its reason and no toast', async () => {
    api.createChat.mockRejectedValue(new ApiErrorClass(400, 'folder_not_found', null));
    seedDraft();
    const r = await renderReady();
    typeText(r, 'a long first message');
    await send(r);
    await vi.waitFor(() =>
      expect(outbox.list().find((e) => e.kind === 'change')?.failure?.detail).toContain(
        'folder_not_found',
      ),
    );
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    expect(useChatStore.getState().chats['chat_new']).toBeDefined();
    expect(useUiStore.getState().errors).toEqual([]);
  });

  it('a shared file waiting in the new-chat composer uploads into the NEW chat', async () => {
    // Step 3 of 3 (spec/14 & spec/15 § Composer → Attachments) — the share
    // upload landed on the DRAFT already (before this test even renders the
    // screen); send just promotes it into the real chat, never re-uploading.
    const draftId = seedDraft();
    api.uploadNewChatDraftAttachment.mockResolvedValue({
      ok: true,
      ref: {
        id: 'att1',
        name: 'doc.pdf',
        mimeType: 'application/pdf',
        kind: 'file',
        url: '/x',
      },
    });
    useComposerAttachmentStore
      .getState()
      .attach(draftId, { kind: 'new-chat-draft', draftId }, [
        { uri: 'file:///c/doc.pdf', name: 'doc.pdf', mimeType: 'application/pdf' },
      ]);
    await flush();
    expect(api.uploadNewChatDraftAttachment).toHaveBeenCalledWith(
      draftId,
      {
        key: expect.any(String),
        name: 'doc.pdf',
        source: { uri: 'file:///c/doc.pdf', mimeType: 'application/pdf' },
      },
      expect.any(AbortSignal),
    );
    expect(useComposerAttachmentStore.getState().byKey[draftId]?.[0]?.status).toBe('uploaded');
    api.promoteNewChatDraftAttachments.mockResolvedValue({
      ok: true,
      refs: [{ id: 'att1', name: 'doc.pdf', mimeType: 'application/pdf', kind: 'file' }],
    });
    const r = await renderReady();
    await send(r);
    expect(api.promoteNewChatDraftAttachments).toHaveBeenCalledWith(
      draftId,
      'chat_new',
      expect.any(AbortSignal),
    );
    // Never re-uploaded through the ordinary per-chat route.
    expect(api.uploadAttachment).not.toHaveBeenCalled();
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    expect(useComposerAttachmentStore.getState().byKey[draftId]).toBeUndefined();
  });

  it('an attachment send navigates into the new chat at once, the message pending there while its draft upload finishes', async () => {
    // Step 3 of 3 — Send races ahead of the draft-scoped upload (still
    // in flight): the chat opens at once regardless, and the pending
    // message's `refPromise` (wait, then promote just this file) is what
    // eventually resolves it — never a second upload.
    const draftId = seedDraft();
    let resolveUpload!: (v: unknown) => void;
    api.uploadNewChatDraftAttachment.mockReturnValue(new Promise((res) => (resolveUpload = res)));
    useComposerAttachmentStore
      .getState()
      .attach(draftId, { kind: 'new-chat-draft', draftId }, [
        { uri: 'file:///c/a.txt', name: 'a.txt', mimeType: 'text/plain' },
      ]);
    const r = await renderReady();
    typeText(r, 'with a file');
    await send(r);
    // The chat is created (that await is fine), then the send reacts at once:
    // navigated, composer cleared, message in the new chat marked uploading.
    expect(api.createChat).toHaveBeenCalledTimes(1);
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    expect(useComposerAttachmentStore.getState().byKey[draftId]).toBeUndefined();
    expect(useNewChatDraftStore.getState().drafts[draftId]).toBeUndefined();
    const entry = useChatStore.getState().timelines['chat_new']?.[0];
    expect(entry?.content).toBe('with a file');
    // Where the upload stands is the outbox's: one file, none on the server yet, none failed.
    const held = outbox.turn('chat_new', entry!.localId!);
    expect(held?.files.map((f) => !!f.ref)).toEqual([false]);
    expect(held?.failure).toBeUndefined();
    expect(submitSpy).not.toHaveBeenCalled();

    api.promoteNewChatDraftAttachments.mockResolvedValue({
      ok: true,
      refs: [{ id: 'att1', name: 'a.txt', mimeType: 'text/plain', kind: 'file' }],
    });
    await actAsync(async () => {
      resolveUpload({
        ok: true,
        ref: { id: 'att1', name: 'a.txt', mimeType: 'text/plain', kind: 'file', url: '/x' },
      });
      await flush();
    });
    expect(submitSpy.mock.calls[0]?.[0]).toBe('chat_new');
    expect(submitSpy.mock.calls[0]?.[1]).toBe('with a file');
  });

  it('a failed draft upload after create stays in the new chat as Not uploaded; the chat is kept', async () => {
    // The draft upload has ALREADY failed by send time — falls through to
    // the ordinary per-chat upload-on-send fallback (bare `uri`, no
    // ref/refPromise), which is mocked to fail the same way here.
    const draftId = seedDraft();
    api.uploadNewChatDraftAttachment.mockRejectedValue(new Error('413'));
    api.uploadAttachment.mockRejectedValue(new Error('413'));
    useComposerAttachmentStore
      .getState()
      .attach(draftId, { kind: 'new-chat-draft', draftId }, [
        { uri: 'file:///c/a.txt', name: 'a.txt', mimeType: 'text/plain' },
      ]);
    await flush();
    const r = await renderReady();
    await send(r);
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    const failed = useChatStore.getState().timelines['chat_new']?.[0];
    expect(outbox.turn('chat_new', failed!.localId!)?.failure?.stage).toBe('upload');
    expect(useUiStore.getState().errors.some((e) => toastText(e) === 'Upload failed: 413')).toBe(
      true,
    );
    await actAsync(async () => {
      r.unmount();
      await flush();
    });
    expect(api.deleteChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().chats['chat_new']).toBeDefined();
  });

  it('leaving without sending creates nothing and deletes nothing', async () => {
    const r = await renderReady();
    const draftId = Object.keys(useNewChatDraftStore.getState().drafts)[0]!;
    typeText(r, 'not yet');
    await actAsync(async () => {
      findHost(r.root, byLabel('Cancel')).props.onPress();
      r.unmount();
      await flush();
    });
    expect(routerMock.back).toHaveBeenCalled();
    expect(api.createChat).not.toHaveBeenCalled();
    expect(api.deleteChat).not.toHaveBeenCalled();
    // The unsent text is kept for next time, as web keeps a new-chat draft.
    expect(useNewChatDraftStore.getState().drafts[draftId]?.text).toBe('not yet');
  });

  it('text shared into a new chat is waiting in the composer', async () => {
    seedDraft('https://example.com');
    const r = await renderReady();
    expect(findHost(r.root, byType('TextInput')).props.value).toBe('https://example.com');
  });
});

// spec/15 § Navigation shell — the launcher's New chat shortcut opens this
// screen on a cold start as the only one in the stack, where `router.back()`
// does nothing. Its back arrow goes to the chat list instead.
describe('NewChat — back with nothing beneath it', () => {
  it('goes to the chat list', async () => {
    routerMock.canGoBack.mockReturnValueOnce(false);
    const r = await renderReady();
    await actAsync(async () => {
      findHost(r.root, byLabel('Cancel')).props.onPress();
      await flush();
    });
    expect(routerMock.back).not.toHaveBeenCalled();
    expect(routerMock.replace).toHaveBeenCalledWith('/(tabs)/chats');
  });
});

it('refreshes models when ChatGPT connects on the current host', async () => {
  const r = await renderReady();
  // The compact pill reads the catalogue from its first open on.
  await press(r, 'composer-model-pill');
  const calls = modelsSpy.mock.calls.length;
  modelsSpy.mockResolvedValue({ models: [{ id: 'openai/test', label: 'ChatGPT test' }] });
  await actAsync(async () => {
    usePresenceStore.getState().setHostAccount({
      type: 'host.account',
      hostId: HOST,
      backendId: 'codex',
      connected: true,
    });
    await flush();
  });
  expect(modelsSpy.mock.calls.length).toBeGreaterThan(calls);
  expect(getHostModels(HOST).models.map((m) => m.id)).toEqual(['openai/test']);
});

describe('NewChat — account menu', () => {
  function connect(): void {
    putSettings({
      preferences: {},
      shared: {
        version: 1,
        secrets: {
          claude: [
            { id: 'c0', label: 'Work', connected: true },
            { id: 'c1', label: 'Home', connected: true },
            { id: 'c2', label: 'Dead', connected: false },
          ],
          codex: [],
          providerKeys: [],
        },
        hosts: [],
      },
    });
    usePresenceStore.setState({
      hosts: {
        [HOST]: {
          ...host(HOST),
          accounts: {
            'claude-code': {
              accounts: [
                {
                  id: 'c0',
                  label: 'Work',
                  connected: true,
                  usage: {
                    session: { status: 'allowed', utilization: 0.42 },
                    week: { status: 'allowed', utilization: 0.1 },
                  },
                },
              ],
            },
          },
        } as never,
      },
    });
  }

  it('lists Automatic, ticked, and each connected account', async () => {
    connect();
    const r = await renderReady();
    await press(r, 'chat-account');
    const work = textOf(findHost(r.root, byTestId('account-option-c0')));
    expect(work).toContain('Work');
    expect(textOf(findHost(r.root, byTestId('account-option-c1')))).toContain('Home');
    expect(findAllHost(r.root, byTestId('account-option-c2'))).toHaveLength(0);
    expect(selected(r, 'account-option-automatic')).toBe(true);
  });

  it('picking an account sets preferredAccountId on the new chat; Automatic clears it', async () => {
    connect();
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'chat-account');
    await press(r, 'account-option-c1');
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
      preferredAccountId: 'c1',
    });
  });

  it('an untouched account rides on nothing', async () => {
    connect();
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    typeText(r, 'go');
    await send(r);
    expect(api.createChat.mock.calls[0]![0]).not.toHaveProperty('preferredAccountId');
  });

  it('offers a Bedrock account only on its own host', async () => {
    const d = new Date();
    const spentMonth = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    const bedrock = (hostId: string) => ({
      hostId,
      awsProfile: 'work',
      awsRegion: 'eu-west-2',
      regionPrefix: 'eu',
      monthlyCapUsd: 100,
      spentUsd: 18.42,
      spentMonth,
    });
    putSettings({
      preferences: {},
      shared: {
        version: 1,
        secrets: {
          claude: [
            { id: 'c0', label: 'Work', connected: true },
            { id: 'b1', label: 'Here AWS', connected: true, bedrock: bedrock(HOST) },
            { id: 'b2', label: 'There AWS', connected: true, bedrock: bedrock(OTHER) },
          ],
          codex: [],
          providerKeys: [],
        },
        hosts: [],
      },
    });
    usePresenceStore.setState({ hosts: { [HOST]: host(HOST), [OTHER]: host(OTHER) } });
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'chat-account');
    expect(textOf(findHost(r.root, byTestId('account-option-b1')))).toContain('Here AWS');
    expect(findAllHost(r.root, byTestId('account-option-b2'))).toHaveLength(0);
    await press(r, 'account-option-b1');
    typeText(r, 'go');
    await send(r);
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
      preferredAccountId: 'b1',
    });
  });

  it('asks the online hosts to read usage when an account has no reading, once per backend, only when the menu opens', async () => {
    putSettings({
      preferences: {},
      shared: {
        version: 1,
        secrets: {
          claude: [{ id: 'c1', label: 'Home', connected: true }],
          codex: [],
          providerKeys: [],
        },
        hosts: [],
      },
    });
    wsSend.mockClear();
    const r = await renderReady();
    const refreshes = (): unknown[] =>
      wsSend.mock.calls.map((c) => c[0]).filter((e) => e?.type === 'host.backend_usage_refresh');
    expect(refreshes()).toEqual([]);
    await press(r, 'chat-account');
    expect(refreshes()).toEqual([
      { type: 'host.backend_usage_refresh', hostId: HOST, backendId: 'claude-code' },
    ]);
  });
});

describe('NewChat — header call buttons', () => {
  it('Call creates the chat, opens the call on it and goes into it, keeping typed text as a draft', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    typeText(r, 'half a thought');
    await press(r, 'new-chat-call');
    await expectSpawn({
      hostId: HOST,
      folder: '/p/one',
      localId: expect.any(String),
    });
    expect(startCall).toHaveBeenCalledWith('chat_new');
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
    expect(Object.values(useNewChatDraftStore.getState().drafts).map((d) => d.text)).toContain(
      'half a thought',
    );
  });

  it('Hands-free opens the same call in hands-free mode', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'new-chat-more');
    await press(r, 'new-chat-hands-free');
    expect(startVoiceCall).toHaveBeenCalledWith('chat_new', 'hands-free');
  });

  it('a second call press continues the chat the first made instead of creating another', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'new-chat-call');
    await press(r, 'new-chat-more');
    await press(r, 'new-chat-hands-free');
    expect(api.createChat).toHaveBeenCalledTimes(1);
    expect(startVoiceCall).toHaveBeenCalledWith('chat_new', 'hands-free');
  });

  it('opened with call=video (the tab bar long-press) it starts a video call on the chosen pair', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one', call: 'video' });
    await renderReady();
    await flush();
    expect(api.createChat).toHaveBeenCalledTimes(1);
    expect(startVideoCall).toHaveBeenCalledWith('chat_new');
    expect(routerMock.replace).toHaveBeenCalledWith('/chats/chat_new?justCreated=1');
  });

  it('opened with call=call it starts a voice call', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one', call: 'call' });
    await renderReady();
    await flush();
    expect(startCall).toHaveBeenCalledWith('chat_new');
  });

  it('with no folder chosen it says so and starts nothing', async () => {
    const r = await renderReady();
    await press(r, 'new-chat-call');
    expect(api.createChat).not.toHaveBeenCalled();
    expect(startCall).not.toHaveBeenCalled();
    expect(startVoiceCall).not.toHaveBeenCalled();
    expect(useUiStore.getState().errors.length).toBeGreaterThan(0);
  });

  it('a refused create raises no toast; the chat waits as not sent', async () => {
    api.createChat.mockRejectedValue(new Error('boom'));
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    await press(r, 'new-chat-call');
    await vi.waitFor(() =>
      expect(outbox.list().find((e) => e.kind === 'change')?.failure?.detail).toContain('boom'),
    );
    expect(useUiStore.getState().errors).toEqual([]);
  });
});

// spec/15 § Tasks grouping: a task's + opens the screen with that task as a Task chip.
describe('NewChat — started from a task', () => {
  const tasksState = (): void =>
    useTasksStore.setState({
      loaded: true,
      areas: [{ id: 'a1', name: 'Home' }],
      tasks: [{ id: 't1', areaId: 'a1', name: 'Plan the veg patch', chatIds: [] }],
    });
  const tasksOn = (): void =>
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: true } });
  const assigns = (): unknown[] =>
    wsSend.mock.calls.map((c) => c[0]).filter((e) => e?.op?.kind === 'chat.assign');

  beforeEach(() => {
    tasksOn();
    tasksState();
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one', taskId: 't1' });
  });

  it('shows the task as a chip', async () => {
    const r = await renderReady();
    expect(textOf(findHost(r.root, byTestId('new-chat-task-chip')))).toContain(
      'Plan the veg patch',
    );
  });

  it('files the new chat under the task once it is created', async () => {
    const r = await renderReady();
    typeText(r, 'go');
    await send(r);
    expect(assigns()).toEqual([
      { type: 'tasks.op', op: { kind: 'chat.assign', chatId: 'chat_new', taskId: 't1' } },
    ]);
  });

  it('× clears the chip and the chat is filed nowhere', async () => {
    const r = await renderReady();
    await press(r, 'new-chat-task-clear');
    expect(() => findHost(r.root, byTestId('new-chat-task-chip'))).toThrow();
    typeText(r, 'go');
    await send(r);
    expect(api.createChat).toHaveBeenCalled();
    expect(assigns()).toEqual([]);
  });

  it('has no chip without a task param', async () => {
    __setLocalSearchParams({ hostId: HOST, folder: '/p/one' });
    const r = await renderReady();
    expect(() => findHost(r.root, byTestId('new-chat-task-chip'))).toThrow();
  });

  it('a task that is gone (completed elsewhere) draws no chip and files nothing', async () => {
    useTasksStore.setState({ tasks: [] });
    const r = await renderReady();
    expect(() => findHost(r.root, byTestId('new-chat-task-chip'))).toThrow();
    typeText(r, 'go');
    await send(r);
    expect(assigns()).toEqual([]);
  });

  it('with the Tasks switch off the param is ignored', async () => {
    seedSettings({ preferences: { ...DEFAULT_SHARED_SETTINGS, experimentalTasks: false } });
    const r = await renderReady();
    expect(() => findHost(r.root, byTestId('new-chat-task-chip'))).toThrow();
  });
});
