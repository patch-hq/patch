// The golden prompt capture: renders every piece of model-facing text Patch writes (PROMPT-AUDIT
// part 1) through the code that builds it today, with fixed slot values, for each provider and
// strictness branch where the text differs. `prompt-goldens.test.ts` compares the result with the
// files in packages/wire/test/golden/prompts. When a prompt moves into the wire catalogue, the
// catalogue's render must reproduce the same bytes under the same key.
//
// A key is `<area>.<what>[.<branch>...]`, lower-case, dots only. It names the file `<key>.txt`.

import {
  DEFAULT_GOAL_MODEL,
  DEFAULT_LINK_SUMMARY_PROMPT,
  DEFAULT_MANAGER_PROMPT,
  DEFAULT_MANAGER_VOICE_PROMPT,
  DEFAULT_MEETING_ACTIONS_PROMPT,
  DEFAULT_MEETING_NOTES_PROMPT,
  DEFAULT_MEETING_NOW_PROMPT,
  DEFAULT_QUESTION_EXPIRED_PROMPT,
  DEFAULT_VOICE_DIRECT_CALL_REPLY,
  DEFAULT_VOICE_GUEST_PROMPT,
  DEFAULT_VOICE_INSTRUCTIONS,
  DEFAULT_VOICE_RELAY_CHAT_REPLY,
  DEFAULT_VOICE_RELAY_FAILURE,
  DEFAULT_VOICE_RELAY_HANDOFF_ANSWER,
  DEFAULT_VOICE_RELAY_UNPROMPTED,
  DEFAULT_WATCH_CHECK_IN_PROMPT,
  MEETING_CLEANUP_INSTRUCTIONS,
  MEETING_NOTES_FRAME,
  MEETING_RESEARCH_INSTRUCTIONS,
  MEETING_RESEARCH_RULES,
  MEETING_WRITEUP_INSTRUCTIONS,
  CONTINUE_TEXT,
  formatAgentReturn,
  formatChatSend,
  type GoalStrictness,
  type GoalView,
  type HookCheckRequestEvent,
  type VoiceProfile,
} from '@patch/wire';
import { DEFAULT_JOB_AUTONOMY_PROMPT } from '@patch/wire/jobs';
import { attachmentLine, ATTACHMENT_BLOCK_HEADER } from '../../src/chatAttachments.js';
import {
  ACKNOWLEDGEMENT_RULE,
  FRAGMENT_RULE,
  MANAGER_QUICK_TOOLS,
  MANAGER_REPLY_RULE,
  MANAGER_TOOLS_RULE,
  MANAGER_VOICE_PREAMBLE,
  managerHostedInstruction,
} from '../../src/audio/managerVoice.js';
import {
  callOpening,
  continuedMessage,
  relayPush,
  SPOKEN_REPLY_RULE,
  startContextText,
  switchedMessage,
  voiceAgentInstructions,
  voiceAgentTools,
} from '../../src/audio/voiceAgent.js';
import { REPLY_AS_YOU, conversationPrompt } from '../../src/audio/cascade-claude.js';
import {
  HANDOFF_REFUSED,
  handoffSpeakerLine,
  speakerInstruction,
} from '../../src/audio/deviceVoice.js';
import { providerSchema, type VoiceProvider } from '../../src/audio/toolSchemas.js';
import { VOICE_HANDOFF_REMINDER } from '../../src/chat/prompt.js';
import { SUBAGENT_REPLY_INSTRUCTION } from '../../src/chat/delegates.js';
import { notMetMessage } from '../../src/chat/goalRunner.js';
import { buildHookAdviceBlock } from '../../src/chat/agentResponseHooks.js';
import {
  APPROVAL_EXPIRED_MESSAGE,
  AUTO_BASH_DENIED_MESSAGE,
  PERMISSION_STOPPED_MESSAGE,
  QUESTION_CANCELLED_MESSAGE,
  QUESTION_SUPERSEDED_MESSAGE,
  SUBAGENT_PERMISSION_DENIED_MESSAGE,
  autoBashDeniedMessage,
  questionExpiredMessage,
} from '../../src/chat/permissionPolicy.js';
import type { GoalAppeal, GoalEvalInput } from '../../src/goalEvalTypes.js';
import { buildPrompt as buildGoalDraftPrompt } from '../../src/goalDraft.js';
import { appealPrompt, buildPrompt as buildJudgePrompt, judgeCore } from '../../src/goalPrompt.js';
import { verdictDefinitions, verdictTool } from '../../src/goalVerdictTool.js';
import { PromptStore, prompts as promptStore } from '../../src/promptStore.js';
import { buildPromptHookQuery } from '../../src/hookCheck.js';
import { buildBranchSendBackPrompt } from '../../src/branchSendBackGen.js';
import { buildLinkSummaryPrompt } from '../../src/linkSummary.js';
import {
  buildCorrectionPrompt,
  buildMeetingPrompt,
  buildResearchPrompt,
  buildWriteupPrompt,
} from '../../src/meetingGen.js';
import { buildPatchToolsServer } from '../../src/mcp.js';
import { restoredNotice } from '../../src/mcpSupervisor.js';
import { noteBlock } from '../../src/notes.js';
import { openChatsNote } from '../../src/chat/preflight.js';
import { skillRerunBlock } from '../../src/chat/prompt.js';
import { handoffNote, managerFinishedNote } from '../../src/chat/specialThread.js';
import { voiceConversationNote } from '../../src/chat/voiceBridge.js';
import { sendBackNote } from '../../src/chat/branchGraph.js';
import { backgroundText } from '../../src/chat/goalJudgeInput.js';
import { documentEditedNote, newCommentNote } from '../../src/docEditor.js';
import { meetingContextNote } from '../../src/meeting.js';
import {
  watchCheckInMessage,
  watchFinishedMessage,
  watchKilledMessage,
  watchMatchMessage,
  watchRerunFailedMessage,
  watchRestartedMessage,
  watchTimedOutMessage,
} from '../../src/watch.js';
import { skillCatalogueText } from '../../src/projectSkills.js';
import { buildPrompt as buildRecurrencePrompt } from '../../src/recurrenceTranslate.js';
import {
  CLASSIFIER_SYSTEM_PROMPT,
  INVESTIGATOR_SYSTEM_PROMPT,
  RESEARCH_SYSTEM_PROMPT,
  backgroundToolDenyMessage,
  docModeDenyMessage,
  detachDenyMessage,
} from '../../src/sdkBackend.js';
import { buildPrompt as buildTitlePrompt } from '../../src/titleGen.js';
import { buildToolRunPrompt } from '../../src/toolRunGen.js';
import {
  buildGoalNote,
  buildGoalReminder,
  buildHiddenNote,
  buildPeriodicReminder,
  buildTodoEditNote,
  buildTodoFireNote,
} from '../../src/todos.js';
import { getPatchToolsPrompt, toolsPromptForCodex } from '../../src/toolsPrompt.js';

export type Goldens = Record<string, string>;

/** A store whose only edit is the judge's extra guidance, to render the branch that has some. */
const withGuidance = new PromptStore({
  overrides: () => ({
    'goal.judge.guidance': {
      text: 'Be sceptical about anything the agent says it will do later.',
      baseHash: 'golden',
      editedAt: 0,
    },
  }),
  legacy: () => undefined,
});

const STRICTNESS: readonly GoalStrictness[] = ['trust', 'review', 'full'];

// ---------------------------------------------------------------------------
// Fixed slot values

const GOALS: GoalView[] = [
  {
    id: 'g1',
    kind: 'checklist',
    text: 'Ship the release',
    title: 'Ship the release',
    items: [
      { id: 'i1', text: 'Tests pass', source: 'user', mark: 'done', note: 'ran them' },
      { id: 'i2', text: 'Changelog written', source: 'user', mark: 'open', note: '' },
    ],
    outcome: null,
  },
  {
    id: 'g2',
    kind: 'prose',
    text: 'Tidy the docs folder',
    title: null,
    items: [],
    outcome: null,
  },
];

const APPEAL: GoalAppeal = {
  itemId: 'i2',
  mark: 'done',
  argument: 'The changelog is in CHANGELOG.md.',
  evidence: [
    { kind: 'file', where: 'CHANGELOG.md', quote: '## 1.2.0' },
    { kind: 'tool_result', where: 'tool call 14' },
  ],
  previous: 'Changelog written: not found in the repo.',
};

function judgeInput(over: Partial<GoalEvalInput> & { strictness: GoalStrictness }): GoalEvalInput {
  return {
    chatId: 'chat-1',
    folder: '/work/app',
    goals: GOALS,
    current: 0,
    background:
      'Running or pending now:\n- RUNNING watch: build\nRecently ended:\n- ended watch: lint: completed (exit 0)',
    agentStatement: 'I have written the tests; the changelog is next.',
    mayAsk: true,
    ...over,
  };
}

const SPEAKER_PROFILES: Record<'owner' | 'household' | 'guest', VoiceProfile> = {
  owner: { id: 'p1', name: 'Alex', access: 'owner', prompt: '' } as VoiceProfile,
  household: { id: 'p2', name: 'Sam', access: 'household', prompt: '' } as VoiceProfile,
  guest: { id: 'p3', name: 'Visitor', access: 'guest', prompt: '' } as VoiceProfile,
};

// ---------------------------------------------------------------------------
// Tools: description and every parameter description, read off the real MCP server

type ZodLike = { _def: Record<string, unknown> };

function paramDescriptions(schema: unknown, path: string, out: string[]): void {
  let node = schema as ZodLike | undefined;
  while (node && node._def) {
    const def = node._def;
    const description = def['description'];
    if (typeof description === 'string') out.push(`${path}: ${description}`);
    const inner = def['innerType'] ?? def['schema'];
    if (inner) {
      node = inner as ZodLike;
      continue;
    }
    if (def['typeName'] === 'ZodArray') {
      paramDescriptions(def['type'], `${path}[]`, out);
    } else if (def['typeName'] === 'ZodObject') {
      const shape = (def['shape'] as () => Record<string, unknown>)();
      for (const [k, v] of Object.entries(shape)) {
        paramDescriptions(v, path === '' ? k : `${path}.${k}`, out);
      }
    }
    return;
  }
}

function toolGoldens(): Goldens {
  const server = buildPatchToolsServer({
    hostSocketPath: '/dev/null',
    chatId: 'golden',
    localKey: 'golden',
    browserTabsOpen: true,
  });
  const registered = (
    server as unknown as {
      _registeredTools: Record<string, { description?: string; inputSchema?: unknown }>;
    }
  )._registeredTools;
  const out: Goldens = {
    'tools.server-instructions':
      (server.server as unknown as { _instructions?: string })._instructions ?? '',
  };
  for (const name of Object.keys(registered).sort()) {
    const tool = registered[name]!;
    const lines: string[] = [];
    paramDescriptions(tool.inputSchema, '', lines);
    out[`tool.${name}`] = [tool.description ?? '', ...lines.map((l) => `\n[param] ${l}`)].join('');
  }
  return out;
}

// ---------------------------------------------------------------------------

export function buildPromptGoldens(): Goldens {
  const g: Goldens = {};

  // --- Chat agent: the appended system text, per provider branch -----------------------------
  const tools = getPatchToolsPrompt();
  const sub = SUBAGENT_REPLY_INSTRUCTION;
  const join = (parts: string[]): string => parts.filter((p) => p.trim() !== '').join('\n\n');
  g['agent.tools-guidance'] = tools;
  g['agent.tools-guidance.codex'] = toolsPromptForCodex(tools);
  g['agent.subagent-reply'] = sub;
  g['agent.manager-prompt'] = DEFAULT_MANAGER_PROMPT;
  // appendedPromptFor: [tools guidance, Manager prompt (Manager only), subagent line], joined.
  g['agent.append.claude.chat'] = join([tools]);
  g['agent.append.claude.manager'] = join([tools, DEFAULT_MANAGER_PROMPT]);
  g['agent.append.claude.subagent'] = join([tools, sub]);
  g['agent.append.codex.chat'] = toolsPromptForCodex(join([tools]));
  g['agent.append.codex.manager'] = toolsPromptForCodex(join([tools, DEFAULT_MANAGER_PROMPT]));
  g['agent.append.codex.subagent'] = toolsPromptForCodex(join([tools, sub]));
  g['agent.append.claude.manager.tools-off'] = join(['', DEFAULT_MANAGER_PROMPT]);
  g['agent.append.acp'] = '';
  Object.assign(g, toolGoldens());

  // --- Goal judge ----------------------------------------------------------------------------
  for (const s of STRICTNESS) {
    g[`goal.judge.core.${s}`] = judgeCore(s);
    g[`goal.judge.prompt.${s}`] = buildJudgePrompt(
      judgeInput({
        strictness: s,
        ...(s === 'trust' ? {} : { historyFile: '/tmp/judge/chat-1.txt' }),
      }),
    );
    g[`goal.judge.prompt.${s}.guidance`] = buildJudgePrompt(
      judgeInput({
        strictness: s,
        ...(s === 'trust' ? {} : { historyFile: '/tmp/judge/chat-1.txt' }),
      }),
      withGuidance,
    );
    g[`goal.judge.prompt.${s}.appeal`] = buildJudgePrompt(
      judgeInput({
        strictness: s,
        appeal: APPEAL,
        mayAsk: false,
        ...(s === 'trust' ? {} : { historyFile: '/tmp/judge/chat-1.txt' }),
      }),
    );
    g[`goal.judge.prompt.${s}.ask-checkin`] = buildJudgePrompt(
      judgeInput({
        strictness: s,
        ask: 'Which of the two changelog files did you mean?',
        checkIn: true,
        current: 1,
        ...(s === 'trust' ? {} : { historyFile: '/tmp/judge/chat-1.txt' }),
      }),
    );
    g[`goal.judge.verdict-tool.${s}`] = JSON.stringify(
      verdictTool({ mayAsk: s !== 'trust' }),
      null,
      2,
    );
    g[`goal.judge.verdict-tool.${s}.checkin`] = JSON.stringify(
      verdictTool({ mayAsk: s !== 'trust', checkIn: true }),
      null,
      2,
    );
  }
  g['goal.judge.appeal'] = appealPrompt();
  g['goal.judge.verdict-definitions'] = JSON.stringify(verdictDefinitions(), null, 2);
  g['goal.judge.verdict-ack'] = promptStore.text('goal.verdict.ack');
  g['goal.draft'] = buildGoalDraftPrompt({
    chatId: 'chat-1',
    folder: '/work/app',
    transcript: 'User: please get the supplier quote\nAgent: looking now',
  });
  g['goal.judge.background.none'] = backgroundText({ running: [], ended: [] });
  g['goal.judge.background.running'] = backgroundText({
    running: ['RUNNING watch: build'],
    ended: ['ended watch: lint: exited (exit 0)'],
  });
  g['goal.judge.background.ended-only'] = backgroundText({
    running: [],
    ended: ['ended watch: lint: exited (exit 0)'],
  });
  g['goal.nudge.not-met'] = notMetMessage('Ship the release', 'The changelog is still missing.');
  g['goal.nudge.not-met.off-track'] = notMetMessage(
    'Ship the release',
    'The changelog is still missing.',
    'It has been going in circles on the build.',
  );
  g['goal.default-model'] = DEFAULT_GOAL_MODEL;

  // --- Bare one-shot profiles and one-shot jobs ----------------------------------------------
  g['oneshot.system.classifier'] = CLASSIFIER_SYSTEM_PROMPT;
  g['oneshot.system.research'] = RESEARCH_SYSTEM_PROMPT;
  g['oneshot.system.investigator'] = INVESTIGATOR_SYSTEM_PROMPT;
  g['oneshot.title'] = buildTitlePrompt({
    chatId: 'chat-1',
    folder: '/work/app',
    firstUserMessage: 'can you help me respond to the workday form?',
  });
  const calls = [
    { tool: 'Bash', args: { command: 'pnpm install' } },
    {
      tool: 'Read',
      args: { file_path: '/work/app/package.json' },
      failed: true,
      outcome: 'ENOENT',
    },
  ];
  g['oneshot.tool-run.batch'] = buildToolRunPrompt({ chatId: 'c', folder: '/f', calls });
  g['oneshot.tool-run.live'] = buildToolRunPrompt({ chatId: 'c', folder: '/f', calls, live: true });
  g['oneshot.branch-send-back'] = buildBranchSendBackPrompt({
    chatId: 'c',
    branchId: 'b',
    folder: '/f',
    firstMessage: 'Why is the retry loop slow?',
    lastAssistantText: 'It backs off for 30 seconds on every attempt.',
  });
  g['oneshot.recurrence'] = buildRecurrencePrompt('every 3rd Sunday between May and August');
  g['oneshot.link-summary.instruction'] = DEFAULT_LINK_SUMMARY_PROMPT;
  g['oneshot.link-summary'] = buildLinkSummaryPrompt({
    prompt: DEFAULT_LINK_SUMMARY_PROMPT,
    url: 'https://example.com/post',
    text: 'The page text.',
  });
  const hookEvent = (extra: Partial<HookCheckRequestEvent['context']>): HookCheckRequestEvent =>
    ({
      type: 'hook.check_request',
      requestId: 'r',
      hookId: 'h',
      kind: 'agent_response',
      prompt: { instructions: 'Check the reply does not promise work it did not do.' },
      timeoutMs: 5000,
      context: {
        message: 'All done.',
        chatId: 'c',
        folder: '/f',
        hostId: 'h',
        specialThread: false,
        ...extra,
      },
    }) as unknown as HookCheckRequestEvent;
  g['oneshot.hook-check'] = buildPromptHookQuery(hookEvent({}));
  g['oneshot.hook-check.tools-images'] = buildPromptHookQuery(
    hookEvent({ toolCallsSummary: 'Bash x3', images: [{}, {}] as never }),
  );

  // --- Meetings -------------------------------------------------------------------------------
  const prompts = {
    now: DEFAULT_MEETING_NOW_PROMPT,
    notes: DEFAULT_MEETING_NOTES_PROMPT,
    actions: DEFAULT_MEETING_ACTIONS_PROMPT,
  };
  g['meeting.now'] = DEFAULT_MEETING_NOW_PROMPT;
  g['meeting.notes'] = DEFAULT_MEETING_NOTES_PROMPT;
  g['meeting.actions'] = DEFAULT_MEETING_ACTIONS_PROMPT;
  g['meeting.frame'] = MEETING_NOTES_FRAME.join('\n');
  g['meeting.cleanup-instructions'] = MEETING_CLEANUP_INSTRUCTIONS.join('\n');
  g['meeting.research-instructions'] = MEETING_RESEARCH_INSTRUCTIONS.join('\n');
  g['meeting.research-rules'] = MEETING_RESEARCH_RULES.join('\n');
  g['meeting.writeup-instructions'] = MEETING_WRITEUP_INSTRUCTIONS.join('\n');
  const lines = [
    { clock: '00:01', speaker: 'Alex', text: 'Shall we move to the new platform?' },
    { clock: '00:02', speaker: 'Sam', text: 'I would wait a quarter.' },
  ];
  const analyse = (final: boolean, earlier: boolean): string =>
    buildMeetingPrompt({
      chatId: 'c',
      previous: {
        now: { headline: 'Platform move', bullets: ['timing'], who: 'Alex' },
        topics: [
          {
            id: 't1',
            at: 60000,
            title: 'Platform',
            points: ['timing'],
            decided: false,
            fixed: true,
          },
        ],
        actions: [{ title: 'Email Sam', kind: 'mine', status: 'pending' }],
      } as never,
      newLines: lines,
      earlierLines: earlier ? [{ clock: '00:00', speaker: 'Alex', text: 'Morning.' }] : [],
      final,
      elapsedMs: 125000,
      myNotes: 'Ask about budget',
      prompts,
    });
  g['meeting.analysis'] = analyse(false, false);
  g['meeting.analysis.earlier'] = analyse(false, true);
  g['meeting.analysis.final'] = analyse(true, true);
  g['meeting.cleanup'] = buildCorrectionPrompt({
    chatId: 'c',
    glossary: ['Patch: patched, pach'],
    context: { now: 'Platform move', topics: ['Platform'] },
    before: ['Alex: Morning.'],
    lines: [{ speaker: 'Sam', text: 'I would wait a quarter' }],
  });
  g['meeting.research'] = buildResearchPrompt({
    chatId: 'c',
    lines,
    existing: ['Platform costs'],
    context: { now: 'Platform move' },
  });
  g['meeting.writeup'] = buildWriteupPrompt({
    chatId: 'c',
    date: '20 Oct',
    durationMinutes: 32,
    lines,
    myNotes: 'Ask about budget',
    points: ['timing'],
    prompts,
  });

  // --- Settings-backed defaults ---------------------------------------------------------------
  g['job.autonomy'] = DEFAULT_JOB_AUTONOMY_PROMPT;
  g['agent.question-expired'] = DEFAULT_QUESTION_EXPIRED_PROMPT;
  g['agent.question-expired.rendered'] = questionExpiredMessage(120);
  g['agent.watch-check-in'] = DEFAULT_WATCH_CHECK_IN_PROMPT;
  g['agent.watch-check-in.rendered'] = DEFAULT_WATCH_CHECK_IN_PROMPT.replace(
    /\{(\w+)\}/g,
    (m, k: string) =>
      ({ description: 'build', running: '12m', lastOutput: 'ok', taskId: 'w1' })[k] ?? m,
  );

  // --- Voice ----------------------------------------------------------------------------------
  g['voice.instructions'] = DEFAULT_VOICE_INSTRUCTIONS;
  g['voice.guest'] = DEFAULT_VOICE_GUEST_PROMPT;
  g['voice.relay.handoff-answer'] = DEFAULT_VOICE_RELAY_HANDOFF_ANSWER;
  g['voice.relay.chat-reply'] = DEFAULT_VOICE_RELAY_CHAT_REPLY;
  g['voice.relay.unprompted'] = DEFAULT_VOICE_RELAY_UNPROMPTED;
  g['voice.relay.failure'] = DEFAULT_VOICE_RELAY_FAILURE;
  g['voice.relay.push'] = relayPush(
    DEFAULT_VOICE_RELAY_CHAT_REPLY,
    ['Chat: Release', 'Your message: how is it going'],
    'It is going well.',
  );
  g['voice.direct-call-reply'] = DEFAULT_VOICE_DIRECT_CALL_REPLY;
  g['voice.manager.prompt'] = DEFAULT_MANAGER_VOICE_PROMPT;
  g['voice.manager.preamble'] = MANAGER_VOICE_PREAMBLE;
  g['voice.manager.fragment-rule'] = FRAGMENT_RULE;
  g['voice.manager.tools-rule'] = MANAGER_TOOLS_RULE;
  g['voice.manager.ack-rule'] = ACKNOWLEDGEMENT_RULE;
  g['voice.manager.reply-rule'] = MANAGER_REPLY_RULE;
  g['voice.manager.instruction.default'] = managerHostedInstruction();
  g['voice.manager.instruction.custom'] = managerHostedInstruction(
    'You are the Manager, by voice.',
    'The Manager sees every chat.',
  );
  g['voice.spoken-reply-rule'] = SPOKEN_REPLY_RULE;
  g['voice.assembled'] = voiceAgentInstructions({
    instructions: DEFAULT_VOICE_INSTRUCTIONS,
    extra: ['Speak slowly.'],
    tone: 'Warm and brief.',
    startContext: 'THE CHAT AS IT STANDS',
  });
  for (const access of ['owner', 'household', 'guest'] as const) {
    g[`voice.speaker.${access}`] = speakerInstruction(
      SPEAKER_PROFILES[access],
      DEFAULT_VOICE_GUEST_PROMPT,
    );
  }
  g['voice.speaker.unrecognised'] = speakerInstruction(null, DEFAULT_VOICE_GUEST_PROMPT);
  g['voice.speaker.handoff-line.owner'] = handoffSpeakerLine(SPEAKER_PROFILES.owner);
  g['voice.speaker.handoff-line.household'] = handoffSpeakerLine(SPEAKER_PROFILES.household);
  g['voice.speaker.handoff-refused'] = HANDOFF_REFUSED;
  const NOW = Date.UTC(2026, 9, 20, 9, 30);
  g['voice.start-context'] = startContextText(
    {
      name: 'Release',
      goal: 'Ship the release',
      openQuestions: ['Which changelog?'],
      recent: [
        { role: 'user', text: 'how is it going', at: NOW - 120000 },
        { role: 'assistant', text: 'Tests pass; changelog next.', at: NOW - 60000 },
      ],
    },
    NOW,
  );
  g['voice.start-context.empty'] = startContextText(
    { name: null, goal: null, openQuestions: [], recent: [] },
    NOW,
  );
  g['voice.call-opening'] = callOpening('The build finished.');
  g['voice.switched'] = switchedMessage('Release', 'THE CHAT AS IT STANDS');
  g['voice.continued'] = continuedMessage('and that is the gist.');
  g['voice.cascade.reply-as-you'] = REPLY_AS_YOU;
  g['voice.cascade.conversation'] = JSON.stringify(
    conversationPrompt([
      { role: 'system', content: 'You are the voice.' },
      { role: 'user', content: 'Hello' },
      {
        role: 'assistant',
        content: 'Hi',
        tool_calls: [
          { id: 'k1', type: 'function', function: { name: 'check_status', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'k1', content: 'idle' },
    ] as never),
    null,
    2,
  );
  g['voice.tools.agent'] = JSON.stringify(
    voiceAgentTools({ handoff: 'always' as never, lookBack: true, switchChat: true }),
    null,
    2,
  );
  g['voice.tools.manager'] = JSON.stringify(MANAGER_QUICK_TOOLS, null, 2);
  const noteSchema = {
    type: 'object',
    properties: {
      level: {
        description: 'How loud',
        anyOf: [{ type: 'integer', minimum: 0, maximum: 10 }, { type: 'string' }],
      },
      mute: { description: 'Mute it' },
    },
    required: ['level'],
  };
  for (const provider of [
    'elevenlabs',
    'gemini',
    'openai',
    'anthropic',
    'groq',
  ] as VoiceProvider[]) {
    g[`voice.tool-schema-notes.${provider}`] = JSON.stringify(
      providerSchema(provider, noteSchema),
      null,
      2,
    );
  }

  // --- Notes added to a chat (each builds `[Note: label] ... [End note]`) ----------------------
  g['note.frame'] = noteBlock('Label', 'Body text.');
  g['note.todo-list-updated'] = buildTodoEditNote([
    { text: 'Write tests', status: 'completed' },
    { text: 'Ship it', status: 'pending', attachments: [{}] as never },
  ] as never);
  g['note.todo-list-updated.empty'] = buildTodoEditNote([]);
  g['note.todo-fired'] = buildTodoFireNote('Ship it');
  g['note.goal-set'] = buildGoalNote('Ship the release');
  g['note.goal-cleared'] = buildGoalNote(null);
  g['note.goal-reminder'] = buildGoalReminder('Ship the release');
  g['note.periodic-reminder'] = buildPeriodicReminder('Drink water.');
  g['note.hidden.hidden'] = buildHiddenNote('hidden');
  g['note.hidden.shown'] = buildHiddenNote('shown');
  g['note.voice-handoff'] = VOICE_HANDOFF_REMINDER;
  g['note.hook-advice'] = buildHookAdviceBlock([
    { hookName: 'tone', analysis: 'Too brisk.', suggestion: 'Soften it.' },
  ] as never);
  g['note.hook-failed'] = buildHookAdviceBlock([
    { hookName: 'tone', analysis: 'timed out', failed: true },
  ] as never);
  g['note.mcp-restored.one'] = restoredNotice(['github']);
  g['note.mcp-restored.many'] = restoredNotice(['github', 'linear']);
  g['note.manager-finished'] = managerFinishedNote(
    { name: 'Release', folder: '/work/app', chatId: 'chat-9', hostName: 'studio', hostId: 'h1' },
    'Tests pass; the changelog is written.',
  );
  g['note.handoff'] = handoffNote('Manager', 2, ['User: how is it going', 'Manager: well']);
  g['note.open-chats'] = openChatsNote('- Release (chat-9) in /work/app');
  g['note.skill-rerun'] = skillRerunBlock('deploy', '# Deploy\nRun the deploy.');
  g['note.voice-conversation'] = voiceConversationNote([
    'User: how is it going',
    'Voice: Tests pass.',
  ]);
  g['note.branch-send-back'] = sendBackNote(
    { fromBranchName: 'Retry loop', summary: 'It backs off for 30 seconds.' },
    '2 min ago',
  );
  g['note.document-edited'] = documentEditedNote('notes.md', '@@ -1 +1 @@\n-old\n+new\n');
  g['note.new-comment'] = newCommentNote({
    path: 'notes.md',
    threadId: 't1',
    anchor: 'the intro',
    text: 'Say more here.',
  });
  g['note.meeting-context'] = meetingContextNote(
    {
      status: 'live',
      transcript: [],
      summary: null,
      now: { headline: 'Platform move', bullets: ['timing'], who: 'Alex' },
      topics: [
        { id: 't1', at: 60000, title: 'Platform', points: ['timing', 'cost'], decided: true },
      ],
      cards: [
        {
          kind: 'fact',
          title: 'Platform costs',
          verdict: 'checked',
          bullets: ['10% more'],
          source: { name: 'Docs', url: 'https://example.com' },
        },
      ],
      actions: [{ title: 'Email Sam', kind: 'mine', status: 'pending' }],
      voices: {},
      startedAt: 0,
      accumulatedMs: 125000,
    } as never,
    [{ at: 65000, text: 'I would wait a quarter.', speaker: 'me' }] as never,
    125000,
  );

  // --- Turn text and tool-result text ---------------------------------------------------------
  g['turn.codex-skill-catalogue'] = skillCatalogueText([
    {
      name: 'deploy',
      file: '/work/.claude/skills/deploy/SKILL.md',
      description: 'Deploy the app.',
    },
    { name: 'long', file: '/work/.claude/skills/long/SKILL.md', description: 'x'.repeat(200) },
  ]) as string;
  g['turn.agent-return'] = formatAgentReturn('Researcher', 'a1', 'Found it.');
  g['turn.send-to'] = formatChatSend('chat-9', 'Release', 'ping');
  g['turn.send-to.untitled'] = formatChatSend('chat-9', null, 'ping');
  g['turn.continue'] = CONTINUE_TEXT;
  const watched = { description: 'build', command: 'pnpm build', taskId: 'w1' };
  g['turn.watch.killed'] = watchKilledMessage(watched, 'the host restarted', 'compiling…');
  g['turn.watch.killed.no-output'] = watchKilledMessage(watched, 'the machine rebooted', '');
  g['turn.watch.rerun-failed'] = watchRerunFailedMessage(watched, 'spawn ENOENT');
  g['turn.watch.restarted'] = watchRestartedMessage(watched, '4m');
  g['turn.watch.timed-out'] = watchTimedOutMessage(watched, '10m');
  g['turn.watch.match.one'] = watchMatchMessage(
    { ...watched, wakeOnMatch: 'ERROR' },
    1,
    'ERROR: disk full',
    '',
  );
  g['turn.watch.match.many'] = watchMatchMessage(
    { ...watched, wakeOnMatch: 'ERROR' },
    3,
    'ERROR: a\nERROR: b',
    '\n(+1 more matching lines)',
  );
  g['turn.watch.finished'] = watchFinishedMessage(watched, 'finished (exit 1)');
  g['turn.watch.check-in'] = watchCheckInMessage(DEFAULT_WATCH_CHECK_IN_PROMPT, {
    description: 'build',
    running: '12m',
    lastOutput: 'ok',
    taskId: 'w1',
  });
  g['turn.attachments'] = [
    ATTACHMENT_BLOCK_HEADER,
    attachmentLine('image', '/work/.attachments/a1-shot.png', 'shot.png'),
  ].join('\n');
  g['denial.auto-bash'] = AUTO_BASH_DENIED_MESSAGE;
  g['denial.auto-bash.reason'] = autoBashDeniedMessage('Looks destructive.');
  g['denial.subagent'] = SUBAGENT_PERMISSION_DENIED_MESSAGE;
  g['denial.approval-expired'] = APPROVAL_EXPIRED_MESSAGE;
  g['denial.question-superseded'] = QUESTION_SUPERSEDED_MESSAGE;
  g['denial.permission-stopped'] = PERMISSION_STOPPED_MESSAGE;
  g['denial.question-cancelled'] = QUESTION_CANCELLED_MESSAGE;
  g['denial.doc-mode.edit'] = docModeDenyMessage('Edit', 'suggest');
  g['denial.doc-mode.write'] = docModeDenyMessage('Write', 'comment');
  g['denial.detach'] = detachDenyMessage();
  g['denial.background-tool'] = backgroundToolDenyMessage('Bash');

  for (const [key, text] of Object.entries(g)) {
    if (typeof text !== 'string') throw new Error(`golden ${key} did not render to a string`);
  }
  return g;
}
