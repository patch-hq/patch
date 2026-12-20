// Round-trip every event type through encode/decode, plus rejection cases.
//
// Per task: covers ALL event types. Failure to add a new event here means
// the test won't break — but we also assert the test cases match the
// EVENT_SCHEMAS registry, which DOES break if you add an event without a test.

import { describe, test, expect } from 'vitest';
import {
  DEFAULT_SHARED_SETTINGS,
  encode,
  decode,
  isWireEvent,
  assertValidPermissionResponse,
  EVENT_SCHEMAS,
  WireDecodeError,
  type WireEvent,
  type WireEventType,
} from '../src/index.js';

const FIXTURES: { [K in WireEventType]: Extract<WireEvent, { type: K }> } = {
  'chat.held_input_expired': {
    type: 'chat.held_input_expired',
    chatId: 'c1',
    text: 'hello',
    heldAt: 1_700_000_000_000,
    hostName: 'host-a',
  },
  'chat.host_offline_span': {
    type: 'chat.host_offline_span',
    chatId: 'c1',
    hostName: 'Mac',
    from: 1_700_000_000_000,
    to: 1_700_000_900_000,
  },
  'chat.question_activity': { type: 'chat.question_activity', chatId: 'c1' },
  'chat.spawned': {
    type: 'chat.spawned',
    chatId: 'c1',
    hostId: 'host-a',
    folder: '/work/proj',
    parentChatId: 'cParent',
    jobId: 'j_00000000000000000000000012',
  },
  'chat.message': {
    type: 'chat.message',
    chatId: 'c1',
    role: 'assistant',
    content: 'hello',
    seq: 0,
  },
  'chat.message_delta': {
    type: 'chat.message_delta',
    chatId: 'c1',
    messageSeq: 0,
    delta: 'hel',
  },
  'chat.input_ack': {
    type: 'chat.input_ack',
    chatId: 'c1',
    localId: 'L1',
  },
  'chat.tool_call': {
    type: 'chat.tool_call',
    chatId: 'c1',
    tool: 'Bash',
    args: { command: 'ls' },
    callId: 'tc-1',
    seq: 1,
  },
  'chat.tool_result': {
    type: 'chat.tool_result',
    chatId: 'c1',
    tool: 'Bash',
    callId: 'tc-1',
    result: 'output',
    seq: 2,
  },
  'chat.provider_context': {
    type: 'chat.provider_context',
    chatId: 'c1',
    providerType: 'model',
    label: 'Model',
    text: 'You are powered by the model named Sonnet 5.',
    seq: 2,
  },
  'chat.judge_ruling': {
    type: 'chat.judge_ruling',
    chatId: 'c1',
    seq: 4,
    rulingId: '1700000000000-ab12cd34',
    at: 1_700_000_000_000,
    model: 'claude-haiku-5-5',
    strictness: 'standard',
    promptHash: 'a1b2c3',
    promptBytes: 1200,
    tools: ['Read', 'Grep'],
    history: { chatId: 'c1', throughSeq: 3 },
  },
  'chat.context': {
    type: 'chat.context',
    chatId: 'c1',
    seq: 3,
    hash: 'a1b2c3',
    manifest: {
      provider: 'claude',
      capturedAt: 1_700_000_000_000,
      items: [
        {
          id: 'patch.tools-guidance',
          kind: 'patch_prompt',
          owner: 'patch',
          grade: 'exact',
          label: 'Patch tools guidance',
          source: 'setting',
          promptId: 'agent.tools-guidance',
        },
      ],
    },
  },
  'chat.note': {
    type: 'chat.note',
    chatId: 'c1',
    label: 'Goal set',
    text: 'A goal has been set on this chat: ship it',
    seq: 3,
  },
  'chat.permission_request': {
    type: 'chat.permission_request',
    chatId: 'c1',
    requestId: 'req-1',
    request: { tool: 'Bash', args: { command: 'rm -rf' }, description: 'dangerous' },
    seq: 3,
  },
  'chat.permission_expiry_update': {
    type: 'chat.permission_expiry_update',
    chatId: 'c1',
    requestId: 'req-1',
    expiry: { at: 1_700_000_060_000, windowMs: 60_000 },
    seq: 4,
  },
  'chat.artifact': {
    type: 'chat.artifact',
    chatId: 'c1',
    artifactId: 'd41d8cd98f00b204e9800998ecf8427e',
    title: 'Bristol bus times',
    url: '/api/chats/c1/artifact/d41d8cd98f00b204e9800998ecf8427e',
    path: 'out/buses.html',
    updatedAt: 1700000000,
    seq: 4,
  },
  'chat.tool_run_summary': {
    type: 'chat.tool_run_summary',
    chatId: 'c1',
    callIds: ['t1', 't2'],
    summary: 'Set up the project locally',
    seq: 5,
  },
  'chat.voice_handoff': {
    type: 'chat.voice_handoff',
    chatId: 'c1',
    handoffId: 'voice-s1-1',
    rowSeq: 3,
    request: 'Is the build green?',
    state: 'answered',
    sentAt: 1700000000000,
    startedAt: 1700000004000,
    endedAt: 1700000038000,
    answer: 'Yes, all green.',
    answerSeqs: [7],
    seq: 8,
  },
  'chat.state': {
    type: 'chat.state',
    permissionMode: 'bypassPermissions',
    chatId: 'c1',
    lastUpdated: 1700000000,
  },
  'chat.stopped': { type: 'chat.stopped', chatId: 'c1', reason: 'user' },
  'chat.running': {
    type: 'chat.running',
    chatId: 'c1',
    items: [
      {
        kind: 'agent',
        id: 'c2',
        label: 'research task',
        status: 'running',
        startedAt: 1,
        canStop: true,
      },
    ],
  },
  'chat.running_stop': { type: 'chat.running_stop', chatId: 'c1', itemId: 'c2' },
  'chat.queued': {
    type: 'chat.queued',
    chatId: 'c1',
    localId: 'L2',
    message: 'queued behind the running turn',
    queueSeq: 1,
  },
  'chat.dequeued': { type: 'chat.dequeued', chatId: 'c1', localId: 'L2', reason: 'running' },
  'chat.queue_refused': {
    type: 'chat.queue_refused',
    chatId: 'c1',
    localId: 'L2',
    action: 'promote',
    reason: 'delivered',
  },
  'chat.unqueue_request': { type: 'chat.unqueue_request', chatId: 'c1', localId: 'L2' },
  // spec/10 § Usage — stop waiting out a limit and try the parked turn now.
  'chat.resume_now_request': { type: 'chat.resume_now_request', chatId: 'c1' },
  'chat.promote_request': { type: 'chat.promote_request', chatId: 'c1', localId: 'L2' },
  // spec/04 ## Message queueing § Edit — replace a queued turn's typed text in place.
  'chat.edit_queued_request': {
    type: 'chat.edit_queued_request',
    chatId: 'c1',
    localId: 'L2',
    message: 'what I meant instead',
  },
  // spec/04 § Branching — edit a user turn (fork a track) and switch tracks.
  'chat.fork_request': {
    type: 'chat.fork_request',
    chatId: 'c1',
    seq: 4,
    message: 'rephrased',
    localId: 'L3',
  },
  'chat.side_request': {
    type: 'chat.side_request',
    chatId: 'c1',
    seq: 5,
    message: 'why did you say that?',
    localId: 'L4',
  },
  'chat.branch_switch_request': {
    type: 'chat.branch_switch_request',
    chatId: 'c1',
    branchId: 'c1-b0',
  },
  'chat.branch_rename_request': {
    type: 'chat.branch_rename_request',
    chatId: 'c1',
    branchId: 'c1-b1',
    name: 'My side thread',
  },
  'chat.send_back_request': {
    type: 'chat.send_back_request',
    chatId: 'c1',
    branchId: 'c1-b1',
  },
  'chat.branches': {
    type: 'chat.branches',
    chatId: 'c1',
    activeBranchId: 'c1-b1',
    branches: [
      { branchId: 'c1-b0', parentBranchId: null, forkFromSeq: null, label: 'main', createdAt: 1 },
      {
        branchId: 'c1-b1',
        parentBranchId: 'c1-b0',
        forkFromSeq: 4,
        label: 'edit 1',
        createdAt: 2,
      },
    ],
  },
  'chat.error': {
    type: 'chat.error',
    chatId: 'c1',
    error: { code: 'sdk_error', message: 'boom' },
    seq: 4,
  },
  'host.online': { type: 'host.online', hostId: 'host-a' },
  'host.chat_facts': {
    type: 'host.chat_facts',
    hostId: 'host-a',
    chats: [
      {
        chatId: 'chat-1',
        turns: [{ turnId: 't1', branchId: 'b1' }],
        requests: [
          {
            id: 'h1',
            question: false,
            kind: 'handoff',
            message: 'cancels',
            label: 'Sign in to Cloudflare',
          },
        ],
        pending: 0,
        owed: null,
        retrying: null,
        declaredQuestion: false,
        toolSince: null,
        failed: null,
        accountId: null,
      },
    ],
    complete: true,
  },
  'host.offline': { type: 'host.offline', hostId: 'host-a', reason: 'heartbeat-timeout' },
  'host.health': {
    type: 'host.health',
    hostId: 'host-a',
    memTotalBytes: 17179869184,
    memAvailableBytes: 1073741824,
    swapTotalBytes: 4294967296,
    swapUsedBytes: 4294967296,
    load1: 12.5,
    cpuCount: 4,
    eventLoopLagMs: 250,
    intervalMs: 15000,
    topProcesses: [{ name: 'vitest', count: 5, rssBytes: 11811160064 }],
  },
  'host.unauthenticated': {
    type: 'host.unauthenticated',
    hostId: 'host-a',
    backendId: 'claude-code',
    reason: 'oauth-expired',
  },
  'server.move.start': { type: 'server.move.start', hostId: 'h1', moveId: 'm1' },
  'server.endpoint': {
    type: 'server.endpoint',
    hostId: 'h1',
    relay: { url: 'wss://relay.example', channel: 'c'.repeat(22), serverKey: 'k'.repeat(43) },
  },
  'server.move.progress': {
    type: 'server.move.progress',
    move: {
      moveId: 'm1',
      state: 'running',
      targetHostId: 'h1',
      targetName: 'Studio',
      steps: [
        { step: 'install', status: 'done' },
        { step: 'stop', status: 'done' },
        { step: 'copy', status: 'active' },
        { step: 'start', status: 'pending' },
        { step: 'reconnect', status: 'pending' },
      ],
      cancellable: true,
      copy: { files: 10, filesDone: 4, bytes: 1000, bytesDone: 400 },
      hosts: { expected: 2, reconnected: 0 },
      startedAt: 1,
      updatedAt: 2,
    },
  },
  'host.host': {
    type: 'host.host',
    hostId: 'host-a',
    hostName: "Tom's MacBook",
    platform: 'darwin',
    arch: 'arm64',
    hostVersion: '0.1.0',
    updateAvailable: false,
    permissionModeDefault: 'bypassPermissions',
    defaultModel: 'claude-opus-5',
    runsManager: true,
    backends: [{ id: 'claude-code', label: 'Claude Code', version: '2.1.220', state: 'present' }],
    components: [{ id: 'kokoro', label: 'Kokoro TTS', bytes: 340_000_000, state: 'not-installed' }],
    voiceLocal: { whisper: false, parakeet: false, kokoro: false },
    voiceCatalog: {},
    autoJobs: { title: true, toolRunLabels: true, sendBackSummary: false },
  },
  'host.account': {
    type: 'host.account',
    hostId: 'host-a',
    backendId: 'claude-code',
    connected: true,
    accountEmail: 'tom@anthropic.com',
  },
  'host.rename': { type: 'host.rename', hostId: 'host-a', hostName: 'hetzner' },
  'host.set_manager': { type: 'host.set_manager', hostId: 'host-a' },
  'host.removed': { type: 'host.removed', hostId: 'host-a' },
  'signin.requested': { type: 'signin.requested', id: 'r1', label: 'Chrome on Mac', expiresAt: 1 },
  'signin.resolved': { type: 'signin.resolved', id: 'r1' },
  'host.settings': {
    type: 'host.settings',
    hostId: 'host-a',
    refreshMcpTools: true,
  },
  'host.backend_install': {
    type: 'host.backend_install',
    hostId: 'host-a',
    backendId: 'claude-code',
  },
  'host.component_install': {
    type: 'host.component_install',
    hostId: 'host-a',
    componentId: 'kokoro',
  },
  'host.component_remove': {
    type: 'host.component_remove',
    hostId: 'host-a',
    componentId: 'kokoro',
  },
  'host.component_progress': {
    type: 'host.component_progress',
    hostId: 'host-a',
    componentId: 'kokoro',
    state: 'downloading',
    receivedBytes: 1024,
    totalBytes: 340_000_000,
  },
  'host.update': { type: 'host.update', hostId: 'host-a' },
  'host.restarting': { type: 'host.restarting', hostId: 'host-a', reason: 'update' },
  'host.update_failed': {
    type: 'host.update_failed',
    hostId: 'host-a',
    from: '1.0.0',
    to: '1.0.1',
    reason: 'not healthy',
    at: '2026-11-18T12:00:00.000Z',
  },
  'host.stage': { type: 'host.stage', hostId: 'host-a', version: '0.1.5' },
  'host.folder_add': { type: 'host.folder_add', hostId: 'host-a', path: '/work/new' },
  'host.folder_remove': { type: 'host.folder_remove', hostId: 'host-a', path: '/work/old' },
  'host.backend_add_account': {
    type: 'host.backend_add_account',
    hostId: 'host-a',
    backendId: 'codex',
    authMethod: 'device',
    requestId: 'signin-1',
    label: 'Work',
  },
  // spec/10 § Usage — read every account's limits from Anthropic now.
  'host.backend_usage_refresh': {
    type: 'host.backend_usage_refresh',
    hostId: 'host-a',
    backendId: 'claude-code',
  },
  // spec/07 § The voice agent — read a provider's models and voices again.
  'host.voice_catalog_refresh': {
    type: 'host.voice_catalog_refresh',
    hostId: 'host-a',
    provider: 'elevenlabs',
  },
  // spec/03 § Settings
  'settings.snapshot': {
    type: 'settings.snapshot',
    hostId: 'host-a',
    version: 3,
    settings: DEFAULT_SHARED_SETTINGS,
    secrets: {
      claude: [
        {
          id: 'a1',
          label: 'Work',
          credential: { accessToken: 'sk-ant-oat01-x', organizationId: 'org-1' },
        },
      ],
      codex: [{ id: 'c1', label: 'ChatGPT', kind: 'chatgpt', authJson: null }],
      providerKeys: { groq: 'gsk_example_not_real_000' },
    },
  },
  'settings.applied': { type: 'settings.applied', hostId: 'host-a', version: 3 },
  'settings.changed': {
    type: 'settings.changed',
    version: 3,
    settings: DEFAULT_SHARED_SETTINGS,
    secrets: {
      claude: [{ id: 'a1', label: 'Work', connected: true, organizationId: 'org-1' }],
      codex: [],
      providerKeys: [{ id: 'groq', set: true, last4: '0000' }],
    },
    hosts: [{ hostId: 'host-a', appliedVersion: 3 }],
  },
  'notifications.changed': { type: 'notifications.changed', unread: 2 },
  'chats.changed': { type: 'chats.changed', action: 'archive', count: 3 },
  'chats.moved': { type: 'chats.moved', count: 3 },
  'timers.changed': {
    type: 'timers.changed',
    timers: [
      {
        id: 'a1b2',
        label: 'pasta',
        kind: 'timer',
        endsAt: 1_700_000_600_000,
        totalMs: 600_000,
        state: 'running',
        deviceId: 'dev-kitchen',
      },
    ],
  },
  'timers.request': {
    type: 'timers.request',
    requestId: 'timers-1',
    action: 'set',
    seconds: 600,
    label: 'pasta',
    deviceId: 'dev-kitchen',
  },
  'timers.response': {
    type: 'timers.response',
    requestId: 'timers-1',
    ok: true,
    message: 'Timer set: the pasta timer, 10 minutes.',
  },
  'screens.request': {
    type: 'screens.request',
    requestId: 'screens-1',
    action: 'show',
    screen: 'Kitchen',
    title: 'Carbonara',
    html: '<h1>Carbonara</h1>',
    fullscreen: false,
  },
  'screens.response': {
    type: 'screens.response',
    requestId: 'screens-1',
    ok: true,
    message: 'Showing "Carbonara" on Kitchen (page a1b2c3).',
  },
  'cards.changed': {
    type: 'cards.changed',
    cards: [{ id: 'c1', text: 'Bins out tonight', detail: 'Green bin too', screens: ['k1'] }],
  },
  'settings.secret_update': {
    type: 'settings.secret_update',
    hostId: 'host-a',
    update: { backendId: 'codex', accountId: 'c1', authJson: '{"tokens":{}}' },
  },
  'settings.account_signed_in': {
    type: 'settings.account_signed_in',
    hostId: 'host-a',
    requestId: 'signin-1',
    account: { id: 'c2', label: 'me@example.com', kind: 'chatgpt', authJson: '{"tokens":{}}' },
  },
  'device.session': { type: 'device.session', deviceId: 'dev-1', name: 'kitchen', active: true },
  'voice.call': {
    type: 'voice.call',
    sessionId: 'sess-1',
    surfaceId: 'surf-1',
    surfaceKind: 'mobile',
    chatId: 'c1',
    active: true,
    startedAt: 1,
  },
  'call.record': {
    type: 'call.record',
    record: {
      callId: 'call-1',
      kind: 'agent',
      chatId: 'c1',
      state: 'live',
      surfaceId: 'surf-1',
      surfaceKind: 'mobile',
      sessionId: 'sess-1',
      startedAt: 1,
      rev: 3,
    },
  },
  'call.set': { type: 'call.set', hostId: 'host-a', records: [] },
  'call.command': {
    type: 'call.command',
    requestId: 'r1',
    op: 'pause',
    callId: 'call-1',
    pauseReason: 'button',
  },
  'call.ack': { type: 'call.ack', requestId: 'r1' },
  'call.surface_gone': { type: 'call.surface_gone', surfaceId: 'surf-1' },
  'voice.calls': {
    type: 'voice.calls',
    hostId: 'host-a',
    calls: [
      {
        sessionId: 'sess-1',
        surfaceId: 'surf-1',
        surfaceKind: 'mobile',
        chatId: 'c1',
        startedAt: 1,
      },
    ],
  },
  'folders.list': {
    type: 'folders.list',
    hostId: 'host-a',
    roots: ['/work/proj'],
    recent: ['/home/tom/notes'],
  },
  'folders.updated': {
    type: 'folders.updated',
    hostId: 'host-a',
    roots: ['/work/proj'],
    recent: [],
  },
  'host.handoff': {
    type: 'host.handoff',
    hostId: 'host-a',
    harnessMcpServers: [],
    claudeSettingsJson: '{"model":"opus"}',
  },
  'host.memory_sync': { type: 'host.memory_sync', hostId: 'host-a', since: 0, scope: 'account' },
  'host.memory_up': {
    type: 'host.memory_up',
    hostId: 'host-a',
    project: 'proj',
    put: [{ file: 'a.md', text: 'x' }],
    del: ['m1'],
  },
  'memory.changes': {
    type: 'memory.changes',
    seq: 3,
    entries: [{ id: 'm1', scope: 'proj', file: 'a.md', text: 'x', rev: 1 }],
    done: true,
  },
  'memories.changed': { type: 'memories.changed' },
  'new_chat_draft.set': {
    type: 'new_chat_draft.set',
    draft: { id: 'draft-1', folder: '/p', text: 'hi' },
  },
  'new_chat_draft.remove': { type: 'new_chat_draft.remove', id: 'draft-1' },
  'tasks.state': {
    type: 'tasks.state',
    areas: [{ id: 'a1', name: 'Home' }],
    tasks: [{ id: 't1', areaId: 'a1', name: 'Veg patch', chatIds: ['c1'] }],
  },
  'tasks.op': { type: 'tasks.op', op: { kind: 'chat.assign', chatId: 'c1', taskId: 't1' } },
  'tasks.place': { type: 'tasks.place', op: { kind: 'area.place', id: 'a1', beforeId: null } },
  'new_chat_draft.updated': {
    type: 'new_chat_draft.updated',
    draft: { id: 'draft-1', folder: '/p', text: 'hi' },
    updatedAt: 1,
  },
  'new_chat_draft.removed': { type: 'new_chat_draft.removed', id: 'draft-1', updatedAt: 1 },
  'new_chat_draft.list': {
    type: 'new_chat_draft.list',
    drafts: [{ id: 'draft-1', folder: '/p', text: 'hi', updatedAt: 1 }],
  },
  'new_chat_draft.attachments_changed': {
    type: 'new_chat_draft.attachments_changed',
    id: 'draft-1',
    attachments: [
      {
        id: 'att-1',
        name: 'photo.png',
        mimeType: 'image/png',
        kind: 'image',
        url: '/api/new-chat-drafts/draft-1/attachment/att-1',
      },
    ],
    updatedAt: 1,
  },
  'new_chat_draft.attachments_list': {
    type: 'new_chat_draft.attachments_list',
    drafts: [
      {
        id: 'draft-1',
        attachments: [
          {
            id: 'att-1',
            name: 'photo.png',
            mimeType: 'image/png',
            kind: 'image',
            url: '/api/new-chat-drafts/draft-1/attachment/att-1',
          },
        ],
        updatedAt: 1,
      },
    ],
  },
  'composer_draft.set': { type: 'composer_draft.set', chatId: 'c1', text: 'not sent yet' },
  'composer_draft.clear': { type: 'composer_draft.clear', chatId: 'c1' },
  'view_position.set': { type: 'view_position.set', page: 'chat', id: 'c1', seq: 12 },
  'view_position.updated': {
    type: 'view_position.updated',
    page: 'chat',
    id: 'c1',
    seq: 12,
    surfaceId: 'srf-a',
    updatedAt: 1_700_000_000_000,
  },
  'composer_draft.updated': {
    type: 'composer_draft.updated',
    chatId: 'c1',
    text: 'not sent yet',
    updatedAt: 1_700_000_000_000,
  },
  'composer_draft.cleared': {
    type: 'composer_draft.cleared',
    chatId: 'c1',
    updatedAt: 1_700_000_000_000,
  },
  'composer_draft.list': {
    type: 'composer_draft.list',
    drafts: [{ chatId: 'c1', text: 'not sent yet', updatedAt: 1_700_000_000_000 }],
  },
  'composer_draft.attachments_changed': {
    type: 'composer_draft.attachments_changed',
    chatId: 'c1',
    attachments: [
      {
        id: 'att-1',
        name: 'photo.png',
        mimeType: 'image/png',
        kind: 'image',
        url: '/api/chats/c1/attachment/att-1',
      },
    ],
    updatedAt: 1_700_000_000_000,
  },
  'composer_draft.attachments_list': {
    type: 'composer_draft.attachments_list',
    drafts: [
      {
        chatId: 'c1',
        attachments: [
          {
            id: 'att-1',
            name: 'photo.png',
            mimeType: 'image/png',
            kind: 'image',
            url: '/api/chats/c1/attachment/att-1',
          },
        ],
        updatedAt: 1_700_000_000_000,
      },
    ],
  },
  'chat.input': { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'lid-1' },
  'chat.settings': { type: 'chat.settings', chatId: 'c1', permissionMode: 'plan' },
  'chat.permission_response': {
    type: 'chat.permission_response',
    requestId: 'req-1',
    approve: true,
  },
  'chat.spawn_request': {
    type: 'chat.spawn_request',
    hostId: 'host-a',
    folder: '/work/x',
    prompt: 'go',
  },
  'chat.continue_request': { type: 'chat.continue_request', chatId: 'c1' },
  'chat.stop_request': { type: 'chat.stop_request', chatId: 'c1' },
  'chat.tool_cancel_request': { type: 'chat.tool_cancel_request', chatId: 'c1', callId: 'call1' },
  'chat.resume_request': { type: 'chat.resume_request', chatId: 'c1' },
  'chat.focus_change': { type: 'chat.focus_change', chatId: 'c1' },
  'chat.pin_request': { type: 'chat.pin_request', chatId: 'c1', pinned: true },
  'voice.end_call_request': {
    type: 'voice.end_call_request',
    chatId: 'c1',
    sessionId: 's1',
    requestId: 'r1',
  },
  'voice.call_ended': { type: 'voice.call_ended', requestId: 'r1', sessionId: 's1' },
  'meeting.control_request': { type: 'meeting.control_request', chatId: 'c1', action: 'start' },
  'meeting.get_request': { type: 'meeting.get_request', chatId: 'c1' },
  'meeting.audio': { type: 'meeting.audio', chatId: 'c1', source: 'mic', audioBase64: 'AA==' },
  'meeting.notes_request': {
    type: 'meeting.notes_request',
    chatId: 'c',
    edit: { op: 'remove', topicId: 't' },
  },
  'meeting.my_notes_request': { type: 'meeting.my_notes_request', chatId: 'c', text: 'x' },
  'meeting.writeup_request': { type: 'meeting.writeup_request', chatId: 'c', regenerate: true },
  'meeting.action_request': {
    type: 'meeting.action_request',
    chatId: 'c1',
    actionId: 'a1',
    decision: 'do',
  },
  'meeting.research_request': { type: 'meeting.research_request', chatId: 'c1', on: true },
  'meeting.state': { type: 'meeting.state', chatId: 'c1', meeting: null },
  'patch.browser_view.frame': {
    type: 'patch.browser_view.frame',
    chatId: 'c1',
    tabId: 't1',
    data: 'AA==',
    width: 1280,
    height: 720,
    url: 'https://example.com/login',
    title: 'Sign in',
  },
  'patch.browser_view.watch': {
    type: 'patch.browser_view.watch',
    chatId: 'c1',
    tabId: 't1',
    watch: true,
  },
  'patch.browser_view.status': {
    type: 'patch.browser_view.status',
    chatId: 'c1',
    active: true,
    action: 'Clicking',
    tabs: [{ tabId: 't1', url: 'https://example.com/login', handedOff: false }],
  },
  'patch.browser_view.stop': { type: 'patch.browser_view.stop', chatId: 'c1' },
  'patch.browser_handoff.state': {
    type: 'patch.browser_handoff.state',
    chatId: 'c1',
    handoffId: 'h1',
    tabId: 't1',
    status: 'waiting',
    reason: 'Sign in',
    startedAt: 1,
  },
  'patch.browser_handoff.input': {
    type: 'patch.browser_handoff.input',
    chatId: 'c1',
    handoffId: 'h1',
    input: { kind: 'text', text: 'hunter2' },
  },
  'patch.browser_handoff.control': {
    type: 'patch.browser_handoff.control',
    chatId: 'c1',
    handoffId: 'h1',
    action: 'done',
  },
  'patch.browser_view.input': {
    type: 'patch.browser_view.input',
    chatId: 'c1',
    tabId: 't1',
    input: { kind: 'pointer', action: 'down', x: 10, y: 20, button: 'left', clickCount: 1 },
  },
  'patch.browser_view.open': {
    type: 'patch.browser_view.open',
    chatId: 'c1',
    url: 'example.com',
  },
  'patch.browser_view.drive': {
    type: 'patch.browser_view.drive',
    chatId: 'c1',
    tabId: 't1',
    driver: 'user',
  },
  'patch.browser_view.clipboard': {
    type: 'patch.browser_view.clipboard',
    chatId: 'c1',
    tabId: 't1',
    text: 'copied',
  },
  'patch.browser_view.form': {
    type: 'patch.browser_view.form',
    chatId: 'c1',
    tabId: 't1',
    formId: 'f1',
    site: 'example.com',
    fields: [
      { field: 'p0', label: 'Email', kind: 'email' },
      { field: 'p1', label: 'Password', kind: 'password' },
    ],
  },
  'chat.archive_request': { type: 'chat.archive_request', chatId: 'c1', archived: true },
  'chat.hide_request': { type: 'chat.hide_request', chatId: 'c1', hidden: true },
  'chat.disable_request': { type: 'chat.disable_request', chatId: 'c1', disabled: true },
  'chat.rotate_request': { type: 'chat.rotate_request', chatId: 'c1', carry: false },
  'manager.finished_run': {
    type: 'manager.finished_run',
    runId: 'run-1',
    chats: [{ chatId: 'c1', hostId: 'd1', folder: '/home/user/project', name: 'Bus tracker' }],
    windowMinutes: 30,
  },
  'manager.finished_result': { type: 'manager.finished_result', runId: 'run-1', delivered: 1 },
  'chat.snooze_request': {
    type: 'chat.snooze_request',
    chatId: 'c1',
    snoozedUntil: 1_700_000_060_000,
    setId: 'set-1',
  },
  'chat.snooze_back_clear_request': { type: 'chat.snooze_back_clear_request', chatId: 'c1' },
  'chat.ask_done_request': { type: 'chat.ask_done_request', chatId: 'c1' },
  'chat.delete_request': { type: 'chat.delete_request', chatId: 'c1', deleted: true },
  'chat.goal_request': {
    type: 'chat.goal_request',
    chatId: 'c1',
    goals: {
      goals: [
        { id: 'g1', kind: 'prose', text: 'Ship it', items: [] },
        {
          id: 'g2',
          kind: 'checklist',
          text: 'Write notes',
          items: [{ id: 'i1', text: 'Outline' }],
        },
      ],
      strictness: 'review',
      checkInEvery: null,
      remindEvery: { unit: 'turns', n: 3 },
    },
  },
  'chat.todos_request': {
    type: 'chat.todos_request',
    chatId: 'c1',
    todos: [
      { text: 'rebuild the index', status: 'in_progress' },
      { text: 'ship it', status: 'pending' },
    ],
  },
  'chat.decision_request': {
    type: 'chat.decision_request',
    chatId: 'c1',
    decisionId: 'd1',
    action: 'answer',
    picks: ['Send'],
    note: 'drop the fan question',
  },
  'chat.rename_request': { type: 'chat.rename_request', chatId: 'c1', name: 'Bed Planner Rework' },
  'chat.reminder_request': {
    type: 'chat.reminder_request',
    chatId: 'c1',
    reminder: 'water plants',
  },
  'chat.loop_request': {
    type: 'chat.loop_request',
    chatId: 'c1',
    loop: { message: 'check on the build', every: '5m' },
  },
  'chat.model_request': {
    type: 'chat.model_request',
    chatId: 'c1',
    model: 'claude-opus-4-1',
  },
  'chat.handoff_recover_request': {
    type: 'chat.handoff_recover_request',
    chatId: 'c1',
    action: 'switch_back',
  },
  'chat.account_request': {
    type: 'chat.account_request',
    chatId: 'c1',
    preferredAccountId: 'account-1',
  },
  'chat.effort_request': {
    type: 'chat.effort_request',
    chatId: 'c1',
    effort: 'high',
  },
  'file.write': { type: 'file.write', chatId: 'c1', path: 'foo.txt', content: 'x' },
  'patch.file_changed': { type: 'patch.file_changed', chatId: 'c1', path: 'foo.txt' },
  'surface.heartbeat': { type: 'surface.heartbeat' },
  'surface.heartbeat_ack': { type: 'surface.heartbeat_ack' },
  'surface.foregrounded': { type: 'surface.foregrounded' },
  'surface.input': { type: 'surface.input', idleMs: 4200, scope: 'system' },
  'surface.speech_engines': {
    type: 'surface.speech_engines',
    stt: [{ engine: 'parakeet', where: 'device', models: ['parakeet-tdt-0.6b-v3'] }],
    tts: [{ engine: 'openai', where: 'cloud', models: ['gpt-4o-mini-tts'], voices: ['coral'] }],
  },
  'surface.backgrounded': { type: 'surface.backgrounded' },
  'patch.peek.request': {
    type: 'patch.peek.request',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    requestId: 'req-1',
    limit: 50,
  },
  'patch.peek.response': {
    type: 'patch.peek.response',
    requestId: 'req-1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
    result: { chat_state: { chatId: 'c2', activity: 'idle' }, events: [], truncated: false },
  },
  'patch.send_to': {
    type: 'patch.send_to',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    message: 'do thing',
    localId: 'L1',
    requestId: 'req-1',
    revealTarget: true,
  },
  'patch.reply.request': {
    type: 'patch.reply.request',
    requestId: 'rr-1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    localId: 'L1',
  },
  'patch.reply.response': {
    type: 'patch.reply.response',
    requestId: 'rr-1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
    result: { text: 'done' },
  },
  'patch.send_to.response': {
    type: 'patch.send_to.response',
    requestId: 'req-1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
  },
  'patch.spawn': {
    type: 'patch.spawn',
    hostId: 'host-a',
    sourceChatId: 'c1',
    folder: '/work/x',
    prompt: 'go',
    requestId: 'req-1',
  },
  'patch.spawn.response': {
    type: 'patch.spawn.response',
    requestId: 'req-1',
    sourceChatId: 'c1',
    hostId: 'host-b',
    folder: '/work/x',
    ok: true,
    chatId: 'c2',
  },
  'patch.history.request': {
    type: 'patch.history.request',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    fromSeq: 0,
    limit: 50,
    requestId: 'req-1',
  },
  'patch.history.response': {
    type: 'patch.history.response',
    requestId: 'req-1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
    result: { events: [], pending: [], nextFromSeq: 12 },
  },
  'patch.host_log.request': {
    type: 'patch.host_log.request',
    requestId: 'r1',
    sourceChatId: 'c1',
    chatId: 'c2',
    lines: 100,
  },
  'patch.host_log.response': {
    type: 'patch.host_log.response',
    requestId: 'r1',
    sourceChatId: 'c1',
    ok: true,
    result: { hostId: 'host-a', path: '/home/u/.patch/logs/daemon.log', lines: ['a', 'b'] },
  },
  'patch.list_chats.request': {
    type: 'patch.list_chats.request',
    sourceChatId: 'c1',
    scope: 'all',
  },
  'patch.list_chats.response': {
    type: 'patch.list_chats.response',
    chats: [{ chatId: 'c1', hostId: 'host-a', hidden: false, snoozed: false, job: false }],
    sourceChatId: 'c1',
    chatCount: 3,
  },
  'patch.search_chats.request': {
    type: 'patch.search_chats.request',
    sourceChatId: 'c1',
    query: 'deploy',
    limit: 10,
  },
  'patch.search_chats.response': {
    type: 'patch.search_chats.response',
    sourceChatId: 'c1',
    query: 'deploy',
    results: [
      {
        chatId: 'c2',
        hostId: 'host-a',
        name: 'Deploys',
        folder: '/w',
        status: 'active',
        hidden: false,
        snoozed: false,
        lastUpdated: 1,
        matchedIn: ['name'],
        excerpts: [{ seq: 3, role: 'user', text: 'deploy it' }],
      },
    ],
    truncated: false,
    chatsWithoutLog: 0,
  },
  'patch.activity.request': {
    type: 'patch.activity.request',
    sourceChatId: 'c1',
    since: 1_000,
    until: 5_000,
  },
  'patch.activity.response': {
    type: 'patch.activity.response',
    sourceChatId: 'c1',
    messages: [
      {
        chatId: 'c2',
        chatName: 'bus watch',
        hostId: 'host-a',
        folder: '/home/tom/bus',
        text: 'is it late',
        ts: 2_000,
      },
    ],
    messagesTruncated: false,
    chatSessions: [
      {
        chatId: 'c2',
        chatName: 'bus watch',
        hostId: 'host-a',
        folder: '/work/bus',
        start: 1_000,
        end: 5_000,
        durationMs: 4_000,
      },
    ],
    sessionsTruncated: false,
  },
  'patch.browser_use.request': {
    type: 'patch.browser_use.request',
    requestId: 'r1',
    action: 'stop',
  },
  'patch.browser_use.response': {
    type: 'patch.browser_use.response',
    requestId: 'r1',
    active: true,
    actionLabel: 'Clicking',
    since: 1_000,
    tabs: 1,
    screen: {
      platform: 'darwin',
      mode: 'ask-when-in-use',
      reach: 'controls',
      reason: 'No display is attached.',
      active: false,
    },
  },
  'patch.screen_control.request': {
    type: 'patch.screen_control.request',
    requestId: 'r1',
    action: 'set-mode',
    mode: 'enabled',
  },
  'patch.stop': { type: 'patch.stop', sourceChatId: 'c1', targetChatId: 'c2', requestId: 'req-1' },
  'patch.stop.response': {
    type: 'patch.stop.response',
    requestId: 'r1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
  },
  'patch.snooze': {
    type: 'patch.snooze',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    snoozedUntil: 1_800_000_000_000,
    requestId: 'req-1',
  },
  'patch.snooze.response': {
    type: 'patch.snooze.response',
    requestId: 'r1',
    sourceChatId: 'c1',
    targetChatId: 'c2',
    ok: true,
  },
  'patch.job_create': {
    type: 'patch.job_create',
    sourceChatId: 'c1',
    jobId: 'j1',
    name: 'morning bus',
  },
  'patch.job_update': { type: 'patch.job_update', sourceChatId: 'c1', jobId: 'j1' },
  'patch.job_delete': { type: 'patch.job_delete', sourceChatId: 'c1', jobId: 'j1' },
  'patch.job_toggle': {
    type: 'patch.job_toggle',
    sourceChatId: 'c1',
    jobId: 'j1',
    enabled: false,
  },
  'patch.jobs.request': {
    type: 'patch.jobs.request',
    requestId: 'r1',
    op: 'list',
  },
  'patch.jobs.response': {
    type: 'patch.jobs.response',
    requestId: 'r1',
    ok: true,
  },
  'patch.webhooks.request': {
    type: 'patch.webhooks.request',
    requestId: 'r1',
    chatId: 'c1',
    op: 'list',
  },
  'patch.webhooks.response': {
    type: 'patch.webhooks.response',
    requestId: 'r1',
    ok: true,
  },
  'patch.background_task_stats.request': {
    type: 'patch.background_task_stats.request',
    requestId: 'bts1',
    chatId: 'c1',
    taskIds: ['baiw888mq'],
  },
  'patch.background_task_stats.response': {
    type: 'patch.background_task_stats.response',
    requestId: 'bts1',
    ok: true,
    stats: [{ taskId: 'baiw888mq', cpuPercent: 98.4, rssBytes: 412_000_000, processes: 3 }],
  },
  'patch.delegate_control.request': {
    type: 'patch.delegate_control.request',
    requestId: 'dc1',
    chatId: 'c1',
    delegateId: 'sub-1',
    action: 'spin_off',
  },
  'patch.delegate_control.response': {
    type: 'patch.delegate_control.response',
    requestId: 'dc1',
    ok: true,
    applied: true,
    spunOffChatId: 'sub-1',
  },
  'patch.watch_checkin.request': {
    type: 'patch.watch_checkin.request',
    requestId: 'wc1',
    chatId: 'c1',
    taskId: 't1',
    checkInSec: 18_000,
  },
  'patch.watch_checkin.response': {
    type: 'patch.watch_checkin.response',
    requestId: 'wc1',
    ok: true,
    updated: true,
  },
  'patch.watch_output.request': {
    type: 'patch.watch_output.request',
    requestId: 'wo1',
    chatId: 'c1',
    taskId: 't1',
    tail: 200,
  },
  'patch.watch_output.response': {
    type: 'patch.watch_output.response',
    requestId: 'wo1',
    ok: true,
    output: 'line one\nline two',
  },
  'patch.files.request': {
    type: 'patch.files.request',
    requestId: 'fr1',
    chatId: 'c1',
    path: 'src',
  },
  'patch.files.response': {
    type: 'patch.files.response',
    requestId: 'fr1',
    ok: true,
    path: 'src',
    entries: [
      { name: 'foo.ts', type: 'file', size: 12 },
      { name: 'lib', type: 'dir' },
    ],
  },
  'patch.file_op.request': {
    type: 'patch.file_op.request',
    requestId: 'fo1',
    chatId: 'c1',
    op: 'rename',
    path: 'src/old.ts',
    to: 'src/new.ts',
  },
  'patch.file_op.response': {
    type: 'patch.file_op.response',
    requestId: 'fo1',
    ok: false,
    error: { code: 'exists', message: 'already exists: src/new.ts' },
  },
  'patch.goal_draft.request': {
    type: 'patch.goal_draft.request',
    requestId: 'gd1',
    chatId: 'c1',
  },
  'patch.goal_draft.response': {
    type: 'patch.goal_draft.response',
    requestId: 'gd1',
    ok: true,
    goal: 'Finish the refactor',
  },
  'patch.doc.request': {
    type: 'patch.doc.request',
    requestId: 'doc1',
    chatId: 'c1',
    path: 'notes.md',
  },
  'patch.doc.response': {
    type: 'patch.doc.response',
    requestId: 'doc1',
    ok: true,
    view: {
      mode: 'propose',
      suggestions: [{ id: 's1', find: 'foo', replace: 'bar', status: 'pending', createdAt: 1 }],
      threads: [
        {
          id: 't1',
          anchor: 'foo',
          resolved: false,
          comments: [{ id: 'c1', author: 'user', text: 'why?', createdAt: 1 }],
        },
      ],
      versions: [{ id: 'v1', content: 'foo bar', savedBy: 'user', createdAt: 1 }],
    },
  },
  'patch.doc_action.request': {
    type: 'patch.doc_action.request',
    requestId: 'da1',
    chatId: 'c1',
    path: 'notes.md',
    action: { op: 'accept_suggestion', id: 's1' },
  },
  'patch.doc_action.response': {
    type: 'patch.doc_action.response',
    requestId: 'da1',
    ok: false,
    error: { code: 'conflict', message: 'suggestion already resolved' },
  },
  'patch.doc_convert.request': {
    type: 'patch.doc_convert.request',
    requestId: 'dc1',
    chatId: 'c1',
    path: 'report.docx',
  },
  'patch.doc_convert.response': {
    type: 'patch.doc_convert.response',
    requestId: 'dc1',
    ok: true,
    mdPath: 'report.md',
    warnings: ['dropped an embedded chart'],
    reused: false,
  },
  'patch.doc_export.request': {
    type: 'patch.doc_export.request',
    requestId: 'de1',
    chatId: 'c1',
    path: 'notes.md',
    format: 'pdf',
  },
  'patch.doc_export.response': {
    type: 'patch.doc_export.response',
    requestId: 'de1',
    ok: true,
    path: 'notes.pdf',
    mimeType: 'application/pdf',
    dataBase64: 'YmFzZTY0',
    warnings: [],
  },
  'host.queue_input': {
    type: 'host.queue_input',
    hostId: 'h1',
    event: { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'L1' },
  },
  'patch.queue_pull.request': {
    type: 'patch.queue_pull.request',
    requestId: 'qp1',
    chatId: 'c1',
  },
  'patch.queue_pull.response': {
    type: 'patch.queue_pull.response',
    requestId: 'qp1',
    items: [{ type: 'chat.input', chatId: 'c1', message: 'while you work', localId: 'L1' }],
  },
  'chat.queue_held': {
    type: 'chat.queue_held',
    chats: [{ chatId: 'c1', held: true }],
    complete: true,
  },
  'chat.turn_started': {
    type: 'chat.turn_started',
    chatId: 'c1',
    turnId: 't1',
    seq: -1,
    at: 1,
    branchId: 'c1-b0',
    harness: 'claude',
    model: null,
    origin: 'user',
    sessionId: 'S1',
  },
  'chat.turn_ended': {
    type: 'chat.turn_ended',
    chatId: 'c1',
    turnId: 't1',
    seq: 4,
    at: 2,
    outcome: 'failed',
    error: { code: 'sdk_error', message: 'boom' },
  },
  'host.record_import': {
    type: 'host.record_import',
    chatId: 'c1',
    events: [
      {
        type: 'chat.artifact',
        chatId: 'c1',
        artifactId: 'a',
        title: 't',
        url: '/a',
        path: 'p',
        updatedAt: 1,
        seq: 4,
      },
    ],
    done: true,
  },
  'host.delegate_entry': {
    type: 'host.delegate_entry',
    parentChatId: 'c1',
    event: { type: 'chat.message', chatId: 'd1', role: 'assistant', content: 'done', seq: 0 },
  },
  'host.record_import_ack': { type: 'host.record_import_ack', chatId: 'c1' },
  'host.outbox': {
    type: 'host.outbox',
    position: 7,
    event: { type: 'chat.message', chatId: 'c1', role: 'assistant', content: 'hi', seq: 3 },
  },
  'host.outbox_ack': { type: 'host.outbox_ack', through: 7 },
  'host.inbox': {
    type: 'host.inbox',
    epoch: 'e1',
    position: 3,
    event: { type: 'chat.input', chatId: 'c1', message: 'hi', localId: 'l1' },
  },
  'host.inbox_ack': { type: 'host.inbox_ack', epoch: 'e1', through: 3 },
  'chat.history_request': {
    type: 'chat.history_request',
    requestId: 'r1',
    chatId: 'c1',
    before: 40,
    limit: 100,
  },
  'chat.history': {
    type: 'chat.history',
    requestId: 'r1',
    chatId: 'c1',
    entries: [{ type: 'chat.message', chatId: 'c1', role: 'assistant', content: 'hi', seq: 39 }],
    more: true,
    through: 41,
    pending: [],
    queued: [],
  },
  'feed.resume': { type: 'feed.resume', after: 12, follow: [{ chatId: 'c1', after: 41 }] },
  'feed.follow': { type: 'feed.follow', follow: [{ chatId: 'c1', after: -1 }] },
  'feed.reset': { type: 'feed.reset', feedPos: 12 },
  'host.reconciled': { type: 'host.reconciled', hostId: 'd1' },
  'host.manager_handover': {
    type: 'host.manager_handover',
    hostId: 'd1',
    epoch: 2,
    nextSeq: 7,
    fromHostName: 'Laptop',
    toHostName: 'Server',
    message: 'user: hello',
  },
  'patch.skills.request': {
    type: 'patch.skills.request',
    requestId: 'sk1',
    folder: '/Users/tom/projects/portfolio',
    hostId: 'd1',
  },
  'patch.skills.response': {
    type: 'patch.skills.response',
    requestId: 'sk1',
    ok: true,
    skills: ['forage', 'plant'],
    paths: {
      forage: '/Users/tom/projects/portfolio/.claude/skills/forage/SKILL.md',
      plant: '/Users/tom/.claude/skills/plant.md',
    },
    descriptions: {
      forage: 'Find wild food nearby.',
    },
    frontmatter: {
      forage: { name: 'forage', description: 'Find wild food nearby.', 'user-invocable': 'true' },
    },
  },
  'patch.backends.request': {
    type: 'patch.backends.request',
    requestId: 'bk1',
    hostId: 'host-a',
  },
  'patch.backends.response': {
    type: 'patch.backends.response',
    requestId: 'bk1',
    hostId: 'host-a',
    backends: [{ id: 'claude-code', version: '2.0.0' }],
    accounts: [],
  },
  'patch.models.request': {
    type: 'patch.models.request',
    requestId: 'md1',
    hostId: 'host-a',
  },
  'patch.models.response': {
    type: 'patch.models.response',
    requestId: 'md1',
    hostId: 'host-a',
    models: [{ id: 'claude-opus-5', label: 'Claude Opus 5', backend: 'claude-code' }],
    errors: [],
    fetchedAt: '2026-08-03T09:00:00.000Z',
  },
  'patch.recurrence.translate.request': {
    type: 'patch.recurrence.translate.request',
    requestId: 'rt1',
    hostId: 'host-a',
    phrase: 'every 3rd Sunday between May and August',
  },
  'patch.recurrence.translate.response': {
    type: 'patch.recurrence.translate.response',
    requestId: 'rt1',
    hostId: 'host-a',
    ok: true,
    rrule: 'FREQ=MONTHLY;BYDAY=SU;BYSETPOS=3;BYMONTH=5,6,7,8;BYHOUR=9;BYMINUTE=0',
  },
  'patch.folders.browse.request': {
    type: 'patch.folders.browse.request',
    requestId: 'fb1',
    hostId: 'host-a',
    dir: '/Users/tom/projects',
  },
  'patch.folders.browse.response': {
    type: 'patch.folders.browse.response',
    requestId: 'fb1',
    hostId: 'host-a',
    ok: true,
    dir: '/Users/tom/projects',
    parent: null,
    entries: [{ name: 'portfolio', path: '/Users/tom/projects/portfolio' }],
  },
  'patch.terminal.open': {
    type: 'patch.terminal.open',
    hostId: 'host-a',
    sessionId: 'term-1',
    folder: '/Users/tom/projects',
  },
  'patch.terminal.input': {
    type: 'patch.terminal.input',
    sessionId: 'term-1',
    data: 'git clone git@github.com:tom/thing.git\n',
  },
  'patch.terminal.signal': {
    type: 'patch.terminal.signal',
    sessionId: 'term-1',
    signal: 'SIGINT',
  },
  'patch.terminal.close': { type: 'patch.terminal.close', sessionId: 'term-1' },
  'patch.terminal.resize': {
    type: 'patch.terminal.resize',
    sessionId: 'term-1',
    cols: 48,
    rows: 20,
  },
  'patch.link_summary.request': {
    type: 'patch.link_summary.request',
    requestId: 'ls1',
    hostId: 'host-a',
    prompt: 'Summarise it.',
    url: 'https://example.com/a',
    text: 'Page text.',
  },
  'patch.link_summary.response': {
    type: 'patch.link_summary.response',
    requestId: 'ls1',
    hostId: 'host-a',
    ok: true,
    summary: 'A page.',
  },
  'patch.host_files.request': {
    type: 'patch.host_files.request',
    requestId: 'hf1',
    hostId: 'host-a',
    op: 'write',
    path: '/Users/tom/.claude/skills/plant/SKILL.md',
    content: '# plant\n',
    baseVersion: 'abc123',
  },
  'patch.host_files.response': {
    type: 'patch.host_files.response',
    requestId: 'hf1',
    hostId: 'host-a',
    ok: true,
    path: '/Users/tom/.claude/skills',
    parent: '/Users/tom/.claude',
    entries: [{ name: 'plant', type: 'dir' }],
  },
  'patch.mcp_app.request': {
    type: 'patch.mcp_app.request',
    requestId: 'ma1',
    hostId: 'host-a',
    chatId: 'c1',
    op: 'call',
    server: 'dash',
    tool: 'refresh',
    arguments: { id: 1 },
  },
  'patch.mcp_app.response': {
    type: 'patch.mcp_app.response',
    requestId: 'ma1',
    hostId: 'host-a',
    ok: true,
    result: { content: [{ type: 'text', text: 'ok' }] },
  },
  'patch.voiceprint.request': {
    type: 'patch.voiceprint.request',
    requestId: 'vp1',
    hostId: 'host-a',
    op: 'embed',
    pcm: 'AAAA',
  },
  'patch.voiceprint.response': {
    type: 'patch.voiceprint.response',
    requestId: 'vp1',
    hostId: 'host-a',
    ok: true,
    voiceprint: Array.from({ length: 256 }, (_, i) => (i === 0 ? 1 : 0)),
    seconds: 6.2,
  },
  'patch.host_search.request': {
    type: 'patch.host_search.request',
    searchId: 'hs1',
    hostId: 'host-a',
    root: '/home/dev/project',
    query: 'needle',
    caseSensitive: true,
  },
  'patch.host_search.cancel': { type: 'patch.host_search.cancel', searchId: 'hs1' },
  'patch.host_search.result': {
    type: 'patch.host_search.result',
    searchId: 'hs1',
    matches: [{ path: 'src/a.ts', line: 3, column: 5, preview: 'a needle here' }],
  },
  'patch.host_search.done': {
    type: 'patch.host_search.done',
    searchId: 'hs1',
    ok: true,
    truncated: false,
  },

  'patch.blob.request': {
    type: 'patch.blob.request',
    requestId: 'b1',
    hostId: 'host-a',
    chatId: 'c1',
    sha: 'a'.repeat(64),
  },
  'patch.blob.response': {
    type: 'patch.blob.response',
    requestId: 'b1',
    hostId: 'host-a',
    ok: true,
    mime: 'image/png',
    data: 'iVBORw0KGgo=',
  },
  'patch.tts.request': {
    type: 'patch.tts.request',
    requestId: 't1',
    hostId: 'host-a',
    text: 'Read this aloud.',
  },
  'patch.tts.response': {
    type: 'patch.tts.response',
    requestId: 't1',
    hostId: 'host-a',
    ok: true,
    mime: 'audio/wav',
    data: 'UklGRg==',
  },
  'patch.chat_move.request': {
    type: 'patch.chat_move.request',
    requestId: 'cm1',
    hostId: 'host-b',
    chatId: 'c1',
    op: 'import',
    folder: '/home/tom/Unite',
    bundle: {
      chatId: 'c1',
      sourceFolder: '/Users/tom/Unite',
      files: [{ path: 'chat/meta.json', data: 'e30=' }],
      attachments: {},
    },
  },
  'patch.chat_move.response': {
    type: 'patch.chat_move.response',
    requestId: 'cm1',
    hostId: 'host-b',
    chatId: 'c1',
    op: 'import',
    ok: false,
    error: { code: 'folder_not_found', message: '/home/tom/Unite is not a directory' },
  },
  'patch.aws_profile_check.request': {
    type: 'patch.aws_profile_check.request',
    requestId: 'ap1',
    hostId: 'host-b',
    awsProfile: 'work',
  },
  'patch.aws_profile_check.response': {
    type: 'patch.aws_profile_check.response',
    requestId: 'ap1',
    hostId: 'host-b',
    exists: true,
    signedIn: null,
  },
  'host.account_spend': {
    type: 'host.account_spend',
    hostId: 'host-b',
    accountId: 'acc-1',
    costUsd: 0.42,
    at: 1_700_000_000_000,
  },
  'patch.terminal.ready': {
    type: 'patch.terminal.ready',
    sessionId: 'term-1',
    cwd: '/Users/tom/projects',
  },
  'patch.terminal.output': {
    type: 'patch.terminal.output',
    sessionId: 'term-1',
    stream: 'stdout',
    data: "Cloning into 'thing'...\n",
  },
  'patch.terminal.command-exit': {
    type: 'patch.terminal.command-exit',
    sessionId: 'term-1',
    code: 1,
  },
  'patch.terminal.exit': {
    type: 'patch.terminal.exit',
    sessionId: 'term-1',
    code: 0,
    reason: 'shell_exit',
  },
  'patch.terminal.error': {
    type: 'patch.terminal.error',
    sessionId: 'term-1',
    code: 'folder_not_found',
    message: 'folder does not exist on the host: /nope',
  },
  'web_bot_auth.sign_request': {
    type: 'web_bot_auth.sign_request',
    hostId: 'd1',
    requestId: 'wba-1',
    authority: 'shop.example',
    directoryUrl: 'https://patch.example/.well-known/http-message-signatures-directory',
  },
  'web_bot_auth.sign_response': {
    type: 'web_bot_auth.sign_response',
    hostId: 'd1',
    requestId: 'wba-1',
    ok: true,
    result: {
      headers: {
        'Signature-Agent': '"https://patch.example/.well-known/http-message-signatures-directory"',
        'Signature-Input': 'sig1=("@authority" "signature-agent")',
        Signature: 'sig1=:YWJjZA==:',
      },
    },
  },
  'patch.audio_relay.open': {
    type: 'patch.audio_relay.open',
    sessionId: 'sess-1',
  },
  'patch.audio_relay.ready': {
    type: 'patch.audio_relay.ready',
    sessionId: 'sess-1',
  },
  'patch.audio_relay.frame': {
    type: 'patch.audio_relay.frame',
    sessionId: 'sess-1',
    data: 'aGVsbG8=',
    binary: false,
  },
  'patch.audio_relay.close': {
    type: 'patch.audio_relay.close',
    sessionId: 'sess-1',
    code: 1000,
    reason: 'ended_by_agent',
  },
  'patch.audio_relay.error': {
    type: 'patch.audio_relay.error',
    sessionId: 'sess-1',
    code: 'connect_failed',
    message: 'voice is not installed on this host',
  },
  'job.exec_request': {
    type: 'job.exec_request',
    hostId: 'd1',
    jobId: 'j_1',
    fireId: 'f_1',
    folder: '/home/tom/projects/portfolio',
    command: 'bin/tick.sh',
    timeoutMs: 60_000,
  },
  'job.exec_result': {
    type: 'job.exec_result',
    jobId: 'j_1',
    fireId: 'f_1',
    ok: true,
    exitCode: 0,
    durationMs: 812,
    stdout: '2 new photos\n',
    stderr: '',
  },
  'host.wake_request': {
    type: 'host.wake_request',
    hostId: 'd1',
    jobId: 'j_1',
    at: 1_792_116_000_000,
  },
  'host.wake_result': {
    type: 'host.wake_result',
    jobId: 'j_1',
    at: 1_792_116_000_000,
    ok: false,
    error: 'the host is not on AC power',
  },
  'hook.check_request': {
    type: 'hook.check_request',
    hostId: 'd1',
    requestId: 'req_1',
    hookId: 'hook_1',
    kind: 'script',
    script: { command: 'exit 0' },
    timeoutMs: 15_000,
    context: {
      message: 'hello',
      chatId: 'c1',
      folder: '/home/tom/projects/portfolio',
      hostId: 'd1',
      specialThread: false,
    },
  },
  'hook.check_result': {
    type: 'hook.check_result',
    requestId: 'req_1',
    hookId: 'hook_1',
    status: 'ok',
    decision: 'pass',
    durationMs: 12,
  },
  'hook.agent_response_check_request': {
    type: 'hook.agent_response_check_request',
    hostId: 'd1',
    chatId: 'c1',
    checkId: 'arc_1',
    folder: '/home/tom/projects/portfolio',
    specialThread: false,
    reply: 'Done — the boiler service is booked for Thursday.',
    toolCallsSummary: 'Ran 2 commands, read 1 file',
  },
  'hook.agent_response_outcome': {
    type: 'hook.agent_response_outcome',
    hostId: 'd1',
    chatId: 'c1',
    checkId: 'arc_1',
    results: [
      {
        hookId: 'hook_1',
        hookName: 'no secrets in replies',
        status: 'ok',
        decision: 'pass',
        durationMs: 10,
      },
    ],
  },
  'patch.voice_note.transcribe_request': {
    type: 'patch.voice_note.transcribe_request',
    requestId: 'vn1',
    surfaceKind: 'mobile',
    format: 'm4a',
    audioBase64: 'AAECAwQ=',
  },
  'patch.voice.direct_call_reading': {
    type: 'patch.voice.direct_call_reading',
    chatId: 'c1',
    callId: 'call-1',
    surfaceId: 's1',
    seq: 12,
    offset: 40,
  },
  'patch.voice.direct_call_timing': {
    type: 'patch.voice.direct_call_timing',
    chatId: 'c1',
    surfaceKind: 'android',
    lines: [{ at: 1, line: 'stt 120ms' }],
  },
  'patch.voice.turn_check_request': {
    type: 'patch.voice.turn_check_request',
    requestId: 'tc-1',
    audioBase64: 'UklGRg==',
  },
  'patch.voice.turn_check_response': {
    type: 'patch.voice.turn_check_response',
    requestId: 'tc-1',
    ok: true,
    probability: 0.93,
  },
  'patch.voice.direct_transcribe_request': {
    type: 'patch.voice.direct_transcribe_request',
    requestId: 'dt-1',
    chatId: 'c1',
    engine: 'groq',
    audioBase64: 'UklGRg==',
  },
  'patch.voice.direct_transcribe_response': {
    type: 'patch.voice.direct_transcribe_response',
    requestId: 'dt-1',
    ok: false,
    error: { code: 'key_missing', message: 'no Groq key is set on this host' },
  },
  'patch.voice.direct_speak_request': {
    type: 'patch.voice.direct_speak_request',
    requestId: 'ds-1',
    chatId: 'c1',
    engine: 'elevenlabs',
    model: 'eleven_flash_v2_5',
    voice: 'v1',
    sound: { stability: 0.7, speed: 0.95 },
    text: 'Done.',
  },
  'patch.voice.direct_speak_response': {
    type: 'patch.voice.direct_speak_response',
    requestId: 'ds-1',
    ok: true,
    pcmBase64: 'AAA=',
  },
  'patch.voice.direct_speak_chunk': {
    type: 'patch.voice.direct_speak_chunk',
    requestId: 'ds-1',
    seq: 0,
    pcmBase64: 'AAA=',
  },
  'patch.voice.direct_flux_open': {
    type: 'patch.voice.direct_flux_open',
    requestId: 'r1',
    chatId: 'c1',
    model: 'flux-general-en',
    eotThreshold: 0.7,
    eagerEotThreshold: 0.5,
    eotTimeoutMs: 5000,
  },
  'patch.voice.direct_flux_audio': {
    type: 'patch.voice.direct_flux_audio',
    requestId: 'r1',
    chatId: 'c1',
    seq: 0,
    pcmBase64: 'AAAA',
  },
  'patch.voice.direct_flux_close': {
    type: 'patch.voice.direct_flux_close',
    requestId: 'r1',
    chatId: 'c1',
  },
  'patch.voice.direct_flux_event': {
    type: 'patch.voice.direct_flux_event',
    requestId: 'r1',
    event: {
      kind: 'end',
      turnIndex: 0,
      transcript: 'hello there',
      windowEnd: 2.4,
      lastWordEnd: 2.0,
      confidence: 0.82,
      trigger: 'model',
      costUsd: 0.0003,
    },
  },
  'patch.voice.direct_flux_closed': {
    type: 'patch.voice.direct_flux_closed',
    requestId: 'r1',
    ok: false,
    retryable: false,
    error: { code: 'engine_failed', message: 'the key was refused' },
  },
  'patch.voice.direct_speak_cancel': {
    type: 'patch.voice.direct_speak_cancel',
    requestId: 'ds-1',
    chatId: 'c1',
  },
  'patch.voice.direct_call_start': { type: 'patch.voice.direct_call_start', chatId: 'c1' },
  'patch.voice.direct_call_end': {
    type: 'patch.voice.direct_call_end',
    chatId: 'c1',
    callId: 'dc-1',
    surfaceKind: 'web',
    startedAt: 1,
    endedAt: 52_001,
    usage: {
      stt: { engine: 'groq', model: 'whisper-large-v3-turbo', utteranceSeconds: [2.5, 14] },
      tts: { engine: 'kokoro', model: 'kokoro-v1', requests: 0, characters: 0 },
    },
  },
  'patch.voice_note.transcribe_response': {
    type: 'patch.voice_note.transcribe_response',
    requestId: 'vn1',
    ok: true,
    transcript: 'buy oat milk',
  },
  'patch.attachment.store_request': {
    type: 'patch.attachment.store_request',
    requestId: 'at1',
    chatId: 'chat_1',
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    name: 'screenshot.png',
    mimeType: 'image/png',
    kind: 'image',
    dataBase64: 'AAECAwQ=',
  },
  'patch.attachment.store_response': {
    type: 'patch.attachment.store_response',
    requestId: 'at1',
    ok: true,
    path: '/home/tom/proj/.patch/attachments/01ARZ3NDEKTSV4RRFFQ69G5FAV-screenshot.png',
  },
  'patch.attachment.delete_request': {
    type: 'patch.attachment.delete_request',
    requestId: 'at2',
    chatId: 'chat_1',
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    name: 'screenshot.png',
  },
  'patch.attachment.delete_response': {
    type: 'patch.attachment.delete_response',
    requestId: 'at2',
    ok: true,
  },
  'patch.artifact.publish_request': {
    type: 'patch.artifact.publish_request',
    requestId: 'ar1',
    chatId: 'c1',
    artifactId: 'd41d8cd98f00b204e9800998ecf8427e',
    title: 'Bristol bus times',
    path: 'out/buses.html',
    html: '<!doctype html><html><body><h1>buses</h1></body></html>',
  },
  'patch.artifact.publish_response': {
    type: 'patch.artifact.publish_response',
    requestId: 'ar1',
    ok: true,
    url: '/api/chats/c1/artifact/d41d8cd98f00b204e9800998ecf8427e',
  },
  'patch.pad.request': {
    type: 'patch.pad.request',
    requestId: 'r1',
    op: 'create',
    chatId: 'c1',
    name: 'Care screens',
    app: 'Dog Log',
    device: 'phone',
    files: [{ path: 'index.html', base64: 'PGgxPmhpPC9oMT4=' }],
  },
  'patch.pad.response': {
    type: 'patch.pad.response',
    requestId: 'r1',
    ok: true,
    result: { id: 'care-screens' },
  },
  'patch.accounts.request': {
    type: 'patch.accounts.request',
    requestId: 'r1',
    op: 'order',
    backendId: 'claude-code',
    accountIds: ['a1', 'a2'],
  },
  'patch.accounts.response': {
    type: 'patch.accounts.response',
    requestId: 'r1',
    ok: true,
    result: { strategy: 'priority', claude: [], codex: [] },
  },
  'patch.api.request': {
    type: 'patch.api.request',
    requestId: 'r1',
    method: 'PUT',
    path: '/api/accounts/claude-code/order',
    body: { accountIds: ['a'] },
  },
  'patch.api.response': {
    type: 'patch.api.response',
    requestId: 'r1',
    status: 200,
    body: { version: 1 },
  },
  'patch.events.subscribe': { type: 'patch.events.subscribe', subscriptionId: 's1' },
  'patch.events.unsubscribe': { type: 'patch.events.unsubscribe', subscriptionId: 's1' },
  'patch.events.event': {
    type: 'patch.events.event',
    subscriptionId: 's1',
    event: { type: 'host.online', hostId: 'h1' },
  },
  notify: {
    type: 'notify',
    chatId: 'c1',
    channel: 'push',
    message: 'done',
    priority: 'urgent',
    kind: 'call',
    callId: 'call-1',
    deepLink: 'citymapper://directions?startcoord=51.4,-2.6&endcoord=51.45,-2.58',
    actions: {
      kind: 'question',
      requestId: 'r1',
      questionText: 'Auth method?',
      options: ['OAuth', 'JWT'],
    },
  },
  'patch.call': {
    type: 'patch.call',
    chatId: 'c1',
    message: 'urgent: prod is down, picking up?',
  },
  'voice.result': { type: 'voice.result', chatId: 'c1', message: 'Milk is on the list' },
  'phone.control': {
    type: 'phone.control',
    chatId: 'c1',
    command: { kind: 'media', action: 'pause' },
  },
  'chat.call_request': {
    type: 'chat.call_request',
    callId: 'call-1',
    chatId: 'c1',
    message: 'urgent: prod is down, picking up?',
  },
  'chat.speak': {
    type: 'chat.speak',
    callId: 'call-1',
    chatId: 'c1',
    message: 'the bus chat is blocked on a permission',
  },
  'device.log_request': { type: 'device.log_request', requestId: 'req-1', sinceMs: 1_000 },
  'chat.call_response': {
    type: 'chat.call_response',
    callId: 'call-1',
    response: 'accept',
  },
  'chat.call_winner': {
    type: 'chat.call_winner',
    callId: 'call-1',
    acceptedSurfaceId: 'srf-phone',
  },
  'chat.call_timeout': {
    type: 'chat.call_timeout',
    callId: 'call-1',
  },
  'patch.diag.inject_permission': {
    type: 'patch.diag.inject_permission',
    chatId: 'thread_manager',
    tool: 'Bash',
    description: 'Run a command — approve?',
  },
  'patch.diag.voice_inject': {
    type: 'patch.diag.voice_inject',
    surfaceId: 'web-dev-1',
    text: 'yes',
  },
  hello: {
    type: 'hello',
    clientType: 'surface-web',
    clientVersion: '1.2.3',
    auth: 'jwt-token',
  },
  ack: { type: 'ack', chatId: 'c1', seq: 42 },
  'pairing.nonce': {
    type: 'pairing.nonce',
    nonce: 'abc',
    surfacePublicKey: 'pk',
    expiresAt: 1700001000,
  },
  'pairing.signed_credential': {
    type: 'pairing.signed_credential',
    nonce: 'abc',
    surfacePublicKey: 'pk',
    credential: 'jwt',
  },
  'auth.revoked': { type: 'auth.revoked', reason: 'user-action' },
  'auth.expired': { type: 'auth.expired', reason: 'credential expired' },
  'auth.ok': {
    type: 'auth.ok',
    accountId: 'acct-1',
    surfaceId: 'srf-1',
    hosts: [
      {
        hostId: 'host-a',
        online: true,
        lastSeenAt: 1_700_000_000_000,
        host: null,
        accounts: [],
      },
    ],
  },
};

describe('codec', () => {
  test('FIXTURES covers every event in EVENT_SCHEMAS', () => {
    const fixtureKeys = new Set(Object.keys(FIXTURES));
    const schemaKeys = new Set(Object.keys(EVENT_SCHEMAS));
    expect(fixtureKeys).toEqual(schemaKeys);
  });

  for (const [eventType, fixture] of Object.entries(FIXTURES)) {
    test(`round-trip: ${eventType}`, () => {
      const encoded = encode(fixture as WireEvent);
      expect(typeof encoded).toBe('string');
      const decoded = decode(encoded);
      expect(decoded).toEqual(fixture);
    });
  }

  test('decode throws WireDecodeError on invalid JSON', () => {
    try {
      decode('not json {');
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WireDecodeError);
      expect((err as WireDecodeError).message).toMatch(/invalid JSON/);
    }
  });

  test('decode throws WireDecodeError on unknown event type', () => {
    expect(() => decode(JSON.stringify({ type: 'totally.made.up', chatId: 'c' }))).toThrow(
      WireDecodeError,
    );
  });

  test('decode throws on chat.message missing seq', () => {
    const bad = { type: 'chat.message', chatId: 'c1', role: 'user', content: 'x' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on chat.input missing localId', () => {
    const bad = { type: 'chat.input', chatId: 'c1', message: 'hi' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('chat.input carries disabledTools (per-chat tool gating) round-trip', () => {
    const evt = {
      type: 'chat.input' as const,
      chatId: 'c1',
      message: 'hi',
      localId: 'lid-1',
      disabledTools: ['Bash', 'mcp__patch__patch_spawn'],
    };
    const decoded = decode(encode(evt as WireEvent));
    expect(decoded).toEqual(evt);
  });

  test('decode rejects chat.input disabledTools that is not a string[]', () => {
    const bad = {
      type: 'chat.input',
      chatId: 'c1',
      message: 'hi',
      localId: 'lid-1',
      disabledTools: 'Bash',
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects chat.edit_queued_request without a localId or message', () => {
    expect(() =>
      decode(JSON.stringify({ type: 'chat.edit_queued_request', chatId: 'c1', message: 'x' })),
    ).toThrow(WireDecodeError);
    expect(() =>
      decode(JSON.stringify({ type: 'chat.edit_queued_request', chatId: 'c1', localId: 'L2' })),
    ).toThrow(WireDecodeError);
  });

  test('decode throws on chat.tool_call missing seq', () => {
    const bad = {
      type: 'chat.tool_call',
      chatId: 'c1',
      tool: 'Bash',
      args: {},
      callId: 'tc',
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode refuses chat.replay: history is read from the server only', () => {
    const gone = { type: 'chat.replay', chatId: 'c1', fromSeq: -1 };
    expect(() => decode(JSON.stringify(gone))).toThrow(WireDecodeError);
  });

  test('decode throws on hello missing clientType', () => {
    const bad = { type: 'hello', clientVersion: '1.0.0' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on notify with bad channel', () => {
    const bad = { type: 'notify', chatId: 'c1', channel: 'sms', message: 'x' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on negative seq', () => {
    const bad = { type: 'chat.message', chatId: 'c1', role: 'user', content: 'x', seq: -1 };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects unknown extra keys (strict schemas)', () => {
    const bad = {
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'x',
      seq: 0,
      somethingElse: 'sneaky',
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects unknown extra keys on nested objects (strict schemas)', () => {
    const bad = {
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'r',
      request: { tool: 't', args: {}, sneaky: true },
      seq: 0,
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('a chat.error outside any stream has no seq, and goes out as -1 for peers below protocol 14', () => {
    const ev: WireEvent = {
      type: 'chat.error',
      chatId: 'pending-spawn',
      error: { code: 'folder_not_found', message: 'folder does not exist: /tmp/nope' },
    };
    expect(JSON.parse(encode(ev))).toMatchObject({ seq: -1 });
    expect(decode(encode(ev))).toEqual(ev);
    expect(decode(JSON.stringify({ ...ev, seq: -1 }))).toEqual(ev);
  });

  test('chat.message still rejects a seq of -1', () => {
    const badMessage = {
      type: 'chat.message',
      chatId: 'c1',
      role: 'user',
      content: 'x',
      seq: -1,
    };
    expect(() => decode(JSON.stringify(badMessage))).toThrow(WireDecodeError);
    // And -2 is rejected on chat.error too.
    const tooNegative = {
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'sdk_error', message: 'boom' },
      seq: -2,
    };
    expect(() => decode(JSON.stringify(tooNegative))).toThrow(WireDecodeError);
  });

  describe('chat.message systemContext (spec/02 § System-reminder disclosure)', () => {
    test('round-trips a user turn carrying one captured reminder', () => {
      const ev: WireEvent = {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'carry on',
        seq: 4,
        systemContext: [
          {
            source: 'patch',
            label: 'Turn interrupted by restart',
            text: 'This turn was already running when the host restarted, so it was cut off partway through.',
          },
        ],
      };
      expect(decode(encode(ev))).toEqual(ev);
    });

    test('round-trips more than one captured reminder, in order', () => {
      const ev: WireEvent = {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'go',
        seq: 5,
        systemContext: [
          { source: 'patch', label: 'Broadcast digest', text: 'Recent broadcasts…' },
          { source: 'patch', label: 'Todo list updated', text: 'The user edited…' },
        ],
      };
      const decoded = decode(encode(ev));
      expect(decoded).toEqual(ev);
      expect((decoded as typeof ev).systemContext?.map((i) => i.label)).toEqual([
        'Broadcast digest',
        'Todo list updated',
      ]);
    });

    test('an older chat.message with no systemContext still decodes fine (additive/optional)', () => {
      const raw = { type: 'chat.message', chatId: 'c1', role: 'user', content: 'hi', seq: 6 };
      const decoded = decode(JSON.stringify(raw)) as WireEvent & { systemContext?: unknown };
      expect(decoded.systemContext).toBeUndefined();
    });

    test('rejects an empty systemContext array rather than an omitted field', () => {
      const bad = {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'hi',
        seq: 7,
        systemContext: [],
      };
      expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
    });

    test('rejects a systemContext item with an unrecognised source', () => {
      const bad = {
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: 'hi',
        seq: 8,
        systemContext: [{ source: 'made-up', label: 'x', text: 'y' }],
      };
      expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
    });
  });

  test('chat.history_request accepts after=-1 (holds nothing yet) and refuses -2', () => {
    const ev: WireEvent = { type: 'chat.history_request', requestId: 'r', chatId: 'c1', after: -1 };
    expect(decode(encode(ev))).toEqual(ev);
    expect(() =>
      decode(
        JSON.stringify({ type: 'chat.history_request', requestId: 'r', chatId: 'c1', after: -2 }),
      ),
    ).toThrow(WireDecodeError);
  });

  test('a logged entry may carry its branch for the record', () => {
    const ev: WireEvent = {
      type: 'chat.message',
      chatId: 'c1',
      role: 'assistant',
      content: 'hi',
      seq: 3,
      branchId: 'b1',
    };
    expect(decode(encode(ev))).toEqual(ev);
  });

  test('WireDecodeError surfaces the zod issue path + message on .message', () => {
    try {
      decode(JSON.stringify({ type: 'chat.input', chatId: 'c1', message: 'hi' }));
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WireDecodeError);
      const e = err as WireDecodeError;
      // Contains a zod path reference (localId) — not the raw payload.
      expect(e.message).toMatch(/localId/);
      // .message is bounded: no raw payload bytes leak in.
      expect(e.message).not.toContain('"type":"chat.input"');
    }
  });

  test('WireDecodeError carries a bounded preview of the offending payload (opt-in)', () => {
    try {
      decode('{"type":"nope"}');
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WireDecodeError);
      const e = err as WireDecodeError;
      expect(e.preview).toContain('nope');
      // The RAW FRAME is on `.preview`, never on `.message` — only the
      // path + issue + the bounded rejected VALUE go there.
      expect(e.message).not.toContain('{"type":"nope"}');
      // spec/03 § Host events (unhappy paths): a refusal names the offending
      // value. Here the discriminator itself is the offending value.
      expect(e.received).toBe('"nope"');
      expect(e.message).toContain('received: "nope"');
    }
  });

  test('the rejected value is named, bounded, and reachable at a nested path', () => {
    // An empty host name is one of the enumerated unhappy paths: the refusal
    // must say WHICH field held WHAT, or it is indistinguishable from an edit
    // that silently did not save.
    try {
      decode(JSON.stringify({ type: 'host.rename', hostId: 'host-a', hostName: '' }));
      expect.fail('expected throw');
    } catch (err) {
      const e = err as WireDecodeError;
      expect(e.message).toContain('hostName');
      expect(e.received).toBe('""');
    }
    // And a long value is truncated rather than pasted whole onto `.message`.
    try {
      decode(JSON.stringify({ type: 'host.rename', hostId: 'host-a', hostName: 42 }));
      expect.fail('expected throw');
    } catch (err) {
      const e = err as WireDecodeError;
      expect(e.received).toBe('42');
    }
    try {
      decode(
        JSON.stringify({ type: 'host.folder_add', hostId: 'host-a', path: ['x'.repeat(200)] }),
      );
      expect.fail('expected throw');
    } catch (err) {
      const e = err as WireDecodeError;
      expect(e.received).toBeDefined();
      expect(e.received!.length).toBe(81); // 80 chars + the ellipsis
      expect(e.received!.endsWith('…')).toBe(true);
    }
  });

  test('chat.input round-trips with voice-device source', () => {
    const ev: WireEvent = {
      type: 'chat.input',
      chatId: 'thread_speakers',
      message: 'lights off',
      localId: 'lid-vd-1',
      source: { kind: 'voice-device', deviceId: 'kitchen' },
    };
    expect(decode(encode(ev))).toEqual(ev);
  });

  test('decode rejects chat.input with bad source kind', () => {
    const bad = {
      type: 'chat.input',
      chatId: 'c1',
      message: 'hi',
      localId: 'l',
      source: { kind: 'mystery', deviceId: 'x' },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects chat.call_response with invalid response', () => {
    const bad = { type: 'chat.call_response', callId: 'c', response: 'maybe' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('voice.result carries the voice device the call was on, and refuses an empty answer', () => {
    const ev = { type: 'voice.result', chatId: 'c1', message: 'done', deviceId: 'kitchen' };
    expect(decode(encode(ev as WireEvent))).toEqual(ev);
    expect(() =>
      decode(JSON.stringify({ type: 'voice.result', chatId: 'c1', message: '' })),
    ).toThrow(WireDecodeError);
  });

  test('decode rejects patch.call missing chatId', () => {
    const bad = { type: 'patch.call' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode accepts a Buffer (utf-8)', () => {
    const event: WireEvent = { type: 'surface.heartbeat' };
    const decoded = decode(Buffer.from(encode(event), 'utf8'));
    expect(decoded).toEqual(event);
  });

  // Group 19: approve-with-edits flow.
  test('chat.permission_response round-trips with decision + editedNewString', () => {
    const event: WireEvent = {
      type: 'chat.permission_response',
      requestId: 'req-9',
      approve: true,
      decision: 'approve_with_edits',
      editedNewString: 'tweaked content',
    };
    const decoded = decode(encode(event));
    expect(decoded).toEqual(event);
  });

  test('chat.permission_response round-trips a deny with a reason', () => {
    const event: WireEvent = {
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'req-reason',
      approve: false,
      decision: 'deny',
      reason: 'use the staging db instead',
    };
    expect(decode(encode(event))).toEqual(event);
  });

  // spec/14 § Main chat panel — Question prompts: the host's echo of an
  // AskUserQuestion resolution carries what was actually picked, so a
  // surface that did not originate the resolution can still show it.
  test('chat.permission_response round-trips with answers', () => {
    const event: WireEvent = {
      type: 'chat.permission_response',
      chatId: 'c1',
      requestId: 'req-answers',
      approve: true,
      decision: 'approve_with_edits',
      editedNewString: JSON.stringify({ 'Which library?': 'date-fns' }),
      answers: { 'Which library?': 'date-fns' },
    };
    const decoded = decode(encode(event));
    expect(decoded).toEqual(event);
  });

  test('chat.permission_request round-trips with proposedDiff', () => {
    const event: WireEvent = {
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'req-1',
      request: {
        tool: 'Edit',
        args: { file_path: '/x.ts' },
        description: 'edit',
        proposedDiff: '--- a/x.ts\n+++ b/x.ts\n',
      },
      seq: 5,
    };
    const decoded = decode(encode(event));
    expect(decoded).toEqual(event);
  });

  test('decode rejects chat.permission_response with unknown decision value', () => {
    const bad = JSON.stringify({
      type: 'chat.permission_response',
      requestId: 'r',
      approve: true,
      decision: 'maybe',
    });
    expect(() => decode(bad)).toThrow(WireDecodeError);
  });

  // spec/09 § What the message says. The doorbell reads this field off the
  // settling frame itself, so a codec that quietly dropped it would leave the
  // whole feature a no-op in production while every unit test above still
  // passed — the frames those build never go near encode/decode.
  describe('chat.state turnSummary survives the codec', () => {
    const settled = {
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'auto',
      lastUpdated: 1700000000,
    } as const;

    test('the agent\u2019s closing text round-trips verbatim', () => {
      const event = {
        ...settled,
        turnSummary: 'Dug over the top bed and sowed rocket \u2014 nothing else outstanding.',
      } as WireEvent;
      const decoded = decode(encode(event));
      expect(decoded).toEqual(event);
      expect((decoded as { turnSummary?: string | null }).turnSummary).toBe(
        'Dug over the top bed and sowed rocket \u2014 nothing else outstanding.',
      );
    });

    test('an explicit null round-trips as null, not as absent', () => {
      const event = { ...settled, turnSummary: null } as WireEvent;
      const decoded = decode(encode(event));
      expect(decoded).toEqual(event);
      expect('turnSummary' in (decoded as object)).toBe(true);
      expect((decoded as { turnSummary?: string | null }).turnSummary).toBeNull();
    });

    test('a frame from a host too old to send it still decodes', () => {
      const decoded = decode(encode(settled as WireEvent));
      expect((decoded as { turnSummary?: string | null }).turnSummary).toBeUndefined();
    });

    test('decode rejects a non-string turnSummary rather than coercing it', () => {
      expect(() => decode(JSON.stringify({ ...settled, turnSummary: 42 }))).toThrow(
        WireDecodeError,
      );
    });
  });

  // Spec constraint: permissionMode must be one of the known modes
  test('decode rejects chat.state with invalid permissionMode value', () => {
    const bad = {
      type: 'chat.state',
      chatId: 'c1',
      permissionMode: 'paused',
      lastUpdated: 1700000000,
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: every chat stream item must carry seq
  test('decode throws on chat.tool_result missing seq', () => {
    const bad = {
      type: 'chat.tool_result',
      chatId: 'c1',
      tool: 'Bash',
      callId: 'tc-1',
      result: 'output',
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on chat.permission_request missing seq', () => {
    const bad = {
      type: 'chat.permission_request',
      chatId: 'c1',
      requestId: 'req-1',
      request: { tool: 'Bash', args: {} },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on chat.error missing seq', () => {
    const bad = {
      type: 'chat.error',
      chatId: 'c1',
      error: { code: 'sdk_error', message: 'boom' },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: daemon.unauthenticated requires reason
  test('decode throws on daemon.unauthenticated missing reason', () => {
    const bad = { type: 'host.unauthenticated' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: notify channel must be exactly push|desktop|speakers
  test('decode rejects notify with channel voice (not in enum)', () => {
    const bad = { type: 'notify', chatId: 'c1', channel: 'voice', message: 'x' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // spec/09 § `### push` — deepLink is optional and additive, so an older
  // daemon/client that never sends it still round-trips cleanly.
  test('decode accepts notify without deepLink (optional field)', () => {
    const ok = { type: 'notify', chatId: 'c1', channel: 'push', message: 'x' };
    expect(() => decode(JSON.stringify(ok))).not.toThrow();
  });

  test('decode rejects notify with an empty deepLink', () => {
    const bad = { type: 'notify', chatId: 'c1', channel: 'push', message: 'x', deepLink: '' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects notify with a deepLink over the 2048-char cap', () => {
    const bad = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      deepLink: 'citymapper://directions?' + 'a'.repeat(2048),
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // spec/09 § Notification actions — absent is the baseline Reply-only case,
  // so an older daemon/client that never sends it still round-trips cleanly.
  test('decode accepts notify without actions (optional field)', () => {
    const ok = { type: 'notify', chatId: 'c1', channel: 'push', message: 'x' };
    expect(() => decode(JSON.stringify(ok))).not.toThrow();
  });

  test('decode accepts notify with permission actions', () => {
    const ok = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      actions: { kind: 'permission', requestId: 'r1' },
    };
    expect(() => decode(JSON.stringify(ok))).not.toThrow();
  });

  test('decode accepts notify with message actions carrying quickReplies', () => {
    const ok = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      actions: { kind: 'message', quickReplies: ['Yes', 'Snooze 10 min'] },
    };
    expect(() => decode(JSON.stringify(ok))).not.toThrow();
  });

  test('decode rejects notify with more than 2 quickReplies', () => {
    const bad = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      actions: { kind: 'message', quickReplies: ['a', 'b', 'c'] },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects notify with more than 3 question options', () => {
    const bad = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      actions: {
        kind: 'question',
        requestId: 'r1',
        questionText: 'q',
        options: ['a', 'b', 'c', 'd'],
      },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode rejects notify actions with an unknown field (strict)', () => {
    const bad = {
      type: 'notify',
      chatId: 'c1',
      channel: 'push',
      message: 'x',
      actions: { kind: 'message', bogus: 'nope' },
    };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: chat.input localId is required (UUID for dedup)
  test('decode throws on chat.input with empty localId', () => {
    const bad = { type: 'chat.input', chatId: 'c1', message: 'hi', localId: '' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: hello requires clientType
  test('decode throws on hello missing clientVersion', () => {
    const bad = { type: 'hello', clientType: 'surface-web' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // Spec constraint: chat.spawned requires chatId and folder
  test('decode throws on chat.spawned missing folder', () => {
    const bad = { type: 'chat.spawned', chatId: 'c1' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  test('decode throws on chat.spawned missing chatId', () => {
    const bad = { type: 'chat.spawned', folder: '/work/proj' };
    expect(() => decode(JSON.stringify(bad))).toThrow(WireDecodeError);
  });

  // `jobId` is server-populated only (packages/server/src/jobs/chat-links.ts) —
  // an old host that has never heard of it must still decode fine, so it's
  // optional and its absence must not throw.
  test('decode accepts chat.spawned with no jobId (old-daemon back-compat)', () => {
    const legacy = { type: 'chat.spawned', chatId: 'c1', hostId: 'd1', folder: '/x' };
    const decoded = decode(JSON.stringify(legacy));
    expect(decoded).toEqual(legacy);
  });

  test('decode accepts an ArrayBuffer frame', () => {
    const event: WireEvent = { type: 'surface.heartbeat' };
    const bytes = new TextEncoder().encode(encode(event));
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    expect(decode(buf)).toEqual(event);
  });

  test('decode throws on an unsupported frame type (not string/Buffer/ArrayBuffer/Uint8Array)', () => {
    try {
      decode(12345 as unknown as string);
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WireDecodeError);
      // No cause is passed for this failure mode, so formatMessage falls back
      // to the bare reason (no zod issue, no SyntaxError to report).
      expect((err as WireDecodeError).message).toBe('unsupported frame type');
    }
  });

  test('WireDecodeError preview and received value never end in half an emoji', () => {
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    // Sweep the padding so one case puts the emoji's halves either side of each limit.
    for (let pad = 0; pad < 4; pad++) {
      const rawLimit = JSON.stringify({
        type: 'chat.message',
        chatId: 'c1',
        role: 'user',
        content: '',
        seq: -1,
      });
      const head = 'a'.repeat(200 - rawLimit.length + 1 + pad);
      try {
        decode(
          JSON.stringify({
            type: 'chat.message',
            chatId: 'c1',
            role: 'user',
            content: `${head}😀😀`,
            seq: -1,
          }),
        );
        expect.fail('expected throw');
      } catch (err) {
        expect(err).toBeInstanceOf(WireDecodeError);
        expect(lone.test((err as WireDecodeError).preview)).toBe(false);
      }
      try {
        decode(
          JSON.stringify({
            type: 'chat.message',
            chatId: 'c1',
            role: 'user',
            content: 'x',
            seq: `${'a'.repeat(77 + pad)}😀😀`,
          }),
        );
        expect.fail('expected throw');
      } catch (err) {
        expect(err).toBeInstanceOf(WireDecodeError);
        const received = (err as WireDecodeError).received ?? '';
        expect(lone.test(received)).toBe(false);
      }
    }
  });

  test('WireDecodeError preview truncates long payloads with a char-count suffix', () => {
    const longMessage = 'x'.repeat(500);
    try {
      decode(
        JSON.stringify({
          type: 'chat.message',
          chatId: 'c1',
          role: 'user',
          content: longMessage,
          seq: -1,
        }),
      );
      expect.fail('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WireDecodeError);
      const preview = (err as WireDecodeError).preview;
      expect(preview.length).toBeLessThan(500);
      expect(preview).toMatch(/…\(\+\d+ chars\)$/);
    }
  });

  // Hosts update their host on their own schedule, so a host answering the
  // skills request without naming each skill's file (or its description) is a
  // normal, current state — not a malformed frame. It must decode, carrying
  // neither.
  test('a skills response that names no files or descriptions still decodes', () => {
    const decoded = decode(
      JSON.stringify({
        type: 'patch.skills.response',
        requestId: 'sk1',
        ok: true,
        skills: ['forage', 'plant'],
      }),
    );
    expect(decoded.type).toBe('patch.skills.response');
    const ev = decoded as Extract<WireEvent, { type: 'patch.skills.response' }>;
    expect(ev.paths).toBeUndefined();
    expect(ev.descriptions).toBeUndefined();
    expect(ev.frontmatter).toBeUndefined();
  });

  test('a skills response carries the whole frontmatter per skill, keyed by field', () => {
    const decoded = decode(
      JSON.stringify({
        type: 'patch.skills.response',
        requestId: 'sk1',
        ok: true,
        skills: ['forage'],
        descriptions: { forage: 'Find wild food nearby.' },
        frontmatter: {
          forage: {
            name: 'forage',
            description: 'Find wild food nearby.',
            'user-invocable': 'true',
          },
        },
      }),
    );
    const ev = decoded as Extract<WireEvent, { type: 'patch.skills.response' }>;
    expect(ev.frontmatter).toEqual({
      forage: { name: 'forage', description: 'Find wild food nearby.', 'user-invocable': 'true' },
    });
  });
});

describe('isWireEvent', () => {
  test('returns true for a valid event', () => {
    expect(isWireEvent({ type: 'surface.heartbeat' })).toBe(true);
    expect(
      isWireEvent({ type: 'chat.message', chatId: 'c1', role: 'user', content: 'hi', seq: 0 }),
    ).toBe(true);
  });

  test('returns false for an invalid or unknown event, without throwing', () => {
    expect(isWireEvent({ type: 'nonsense' })).toBe(false);
    expect(isWireEvent({ type: 'chat.message', chatId: 'c1' })).toBe(false);
    expect(isWireEvent(null)).toBe(false);
    expect(isWireEvent('not an object')).toBe(false);
  });
});

describe('assertValidPermissionResponse', () => {
  test('does not throw when decision is not approve_with_edits', () => {
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: false,
        decision: 'deny',
      }),
    ).not.toThrow();
  });

  test('does not throw when approve_with_edits carries a non-empty editedNewString', () => {
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: true,
        decision: 'approve_with_edits',
        editedNewString: 'new content',
      }),
    ).not.toThrow();
  });

  test('throws when approve_with_edits is missing editedNewString', () => {
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: true,
        decision: 'approve_with_edits',
      }),
    ).toThrowError(/requires editedNewString/);
  });

  // spec/03 § Answering with content: required means present and a string, not
  // non-empty. An empty string is how an edit that DELETES the content is
  // approved (an `Edit` with an empty `new_string`, a `Write` of an empty file).
  test('does not throw when approve_with_edits carries an empty-string editedNewString', () => {
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: true,
        decision: 'approve_with_edits',
        editedNewString: '',
      }),
    ).not.toThrow();
  });

  test('throws when approve_with_edits carries a null editedNewString', () => {
    expect(() =>
      assertValidPermissionResponse({
        type: 'chat.permission_response',
        requestId: 'r',
        approve: true,
        decision: 'approve_with_edits',
        editedNewString: null,
      }),
    ).toThrowError(/requires editedNewString/);
  });
});

describe('chat.fork_request carries what an edited turn is sent with', () => {
  test('an attachments-only edit (empty message) round-trips', () => {
    const event: WireEvent = {
      type: 'chat.fork_request',
      chatId: 'c1',
      seq: 4,
      message: '',
      localId: 'L4',
      attachments: [{ id: 'a1', name: 'pic.png', mimeType: 'image/png', kind: 'image' }],
    };
    expect(decode(encode(event))).toEqual(event);
  });
  test('attachments and disabledTools round-trip', () => {
    const event: WireEvent = {
      type: 'chat.fork_request',
      chatId: 'c1',
      seq: 4,
      message: 'rephrased',
      localId: 'L3',
      attachments: [{ id: 'a1', name: 'pic.png', mimeType: 'image/png', kind: 'image' }],
      disabledTools: ['WebSearch'],
    };
    expect(decode(encode(event))).toEqual(event);
  });
});
