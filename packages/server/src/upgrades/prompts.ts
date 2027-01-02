// Edited prompts were settings of their own, each holding its default until edited. The edited ones become
// entries of `promptOverrides`. A release's own default is told from an edit by its hash: every default a release
// ever wrote is here, oldest first.

import { createHash } from 'node:crypto';
import { editSettings, isRecord, type Raw } from './saved-json.js';
import type { Upgrade } from './index.js';

interface OldPrompt {
  id: string;
  defaults: readonly string[];
}

const OLD_PROMPTS: Record<string, OldPrompt> = {
  managerPrompt: {
    id: 'agent.manager-prompt',
    defaults: ['4bc00ddfbfab0c6beecc385d9c3c3c8b95cd1a79b7c9de126b5ac7f0df676bed'],
  },
  managerVoicePrompt: {
    id: 'voice.manager.prompt',
    defaults: [
      '253b552478773ca5d2174044636a81086050deaaed61d0e70cb057e0f9e17e17',
      '14a3f3e4b4b3e9949ddbc5d6e51d37e984830ae18dd9e54268dbab2fbadb61da',
    ],
  },
  voiceInstructions: {
    id: 'voice.instructions',
    defaults: ['bc800f451ccf79ece3c118eaf7e6383dc361cecc74f7cbe1ec1356c652719613'],
  },
  voiceGuestPrompt: {
    id: 'voice.guest',
    defaults: ['4f8d61562f0915da68948405fa2b012081bdf0ba47bc07727f53ce443a7211fa'],
  },
  voiceRelayHandoffAnswer: {
    id: 'voice.relay.handoff-answer',
    defaults: ['36708da834849fbfb595946cadbeee8d65bdef06c7d8953673b208eb31900a73'],
  },
  voiceRelayChatReply: {
    id: 'voice.relay.chat-reply',
    defaults: ['75a1fae1f095033e4e780611de4fc9bcdd6091e19653e6a9335333e8cb476a37'],
  },
  voiceRelayUnprompted: {
    id: 'voice.relay.unprompted',
    defaults: ['8a39883b52f7ffea2fca77feb47304107c0192277e63bcc174054af0fa0a5e41'],
  },
  voiceRelayFailure: {
    id: 'voice.relay.failure',
    defaults: ['b9e4e054c42152020e5f8d8ed8cedbd183025f645df0772d1f46f476907eafb7'],
  },
  voiceDirectCallReply: {
    id: 'voice.direct-call-reply',
    defaults: ['9e111257ac124768762af56d22a6db3b85624bac68d2086142aab37567ed1422'],
  },
  goalGuidance: { id: 'goal.judge.guidance', defaults: [] },
  meetingNowPrompt: {
    id: 'meeting.now',
    defaults: ['87f9bb24d6882cf56d646d583b57d08ccd49244885daee524fc6dd5da0b0a087'],
  },
  meetingNotesPrompt: {
    id: 'meeting.notes',
    defaults: [
      '1c5b988461dc3e023473c28263dbc36404f1d31d8d5ea71a105f0affc0765403',
      'f5b5ee34ecf4d45da1988d8091039bad693a7c71a52f7c61bf6894c98e756b5a',
      '9111975662592b4e297311f0f72055f01b9090c4f1480c6256e9cd3f3cfdf6c2',
      'b9660f921fa56b4fec2ad4db5d93b96b9537eb2196916bfa777941f64e10e85f',
      '6fe47528e6e0a5ec822c347dbc8a947fccbefa8c6b876c400a146b87e9bbec4c',
    ],
  },
  meetingActionsPrompt: {
    id: 'meeting.actions',
    defaults: [
      '260c114f030d5a9f3d23e91830802c3c3e2105a3ab4ef8d2ed0b21c20aeb7b6a',
      '7b3d1e7d6da304053f759819be774cc4ea3e0e6c3332d571ae1c2698f5c08f28',
      'd17c3ddb3c2b9d4a4b4a08b4f76cc60ec566fff77774253873a3c28bbefaa265',
    ],
  },
  watchCheckInPrompt: {
    id: 'agent.watch-check-in',
    defaults: ['b62390531d82d1204a0cab7f552bfa719b9e1e92803a91e20e2b339866d35f8e'],
  },
  questionExpiredPrompt: {
    id: 'agent.question-expired',
    defaults: ['ec8d47f9b52595ef914396a60c0e7969b133b3f01e7620c4dd730bcd86279fb6'],
  },
  jobAutonomyPrompt: {
    id: 'job.autonomy',
    defaults: ['a58c7b2070d8f1f1d61efd35e82115f4de760f67b146028b7ca707ae313b532e'],
  },
  harnessSystemPrompt: { id: 'agent.system-prompt', defaults: [] },
};

const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

export function promptsIntoOverrides(raw: Raw, now: number): void {
  const overrides: Raw = isRecord(raw['promptOverrides']) ? raw['promptOverrides'] : {};
  const edited = (id: string, text: string, madeAgainst = hash('')): void => {
    overrides[id] ??= { text, baseHash: madeAgainst, editedAt: now };
  };
  for (const [field, { id, defaults }] of Object.entries(OLD_PROMPTS)) {
    const text = raw[field];
    delete raw[field];
    if (typeof text === 'string' && text !== '' && !defaults.includes(hash(text)))
      edited(id, text, defaults.at(-1));
  }
  const guidance = raw['harnessToolsPrompt'];
  delete raw['harnessToolsPrompt'];
  // Empty is an edit here: it turned the guidance off.
  if (typeof guidance === 'string') edited('agent.tools-guidance', guidance);
  const tools = raw['toolPromptOverrides'];
  delete raw['toolPromptOverrides'];
  for (const [name, text] of Object.entries(isRecord(tools) ? tools : {}))
    if (typeof text === 'string' && text !== '') edited(`tool.${name}`, text);
  if (Object.keys(overrides).length > 0) raw['promptOverrides'] = overrides;
}

export const prompts: Upgrade = {
  name: 'edited prompts are overrides',
  run: (ctx) => editSettings(ctx, (raw) => promptsIntoOverrides(raw, Date.now())),
};
