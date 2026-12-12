// Chat agent prompts (BUILD-PLAN § 1, group "Chat agent"): what Patch appends to the agent's system
// prompt, the texts it sends the agent as turns (background-task messages), and what the agent is
// told when a call is refused. Wording is carried across unchanged from the host; the golden
// prompts prove it. Frames other code parses (`[from …]`, `[Attachments]`, `Continue`, `[watch]`)
// are protocol, not prompts, and stay in code.

import { DEFAULT_MANAGER_PROMPT } from '../manager-prompt.js';
import { DEFAULT_QUESTION_EXPIRED_PROMPT } from '../question-expired-prompt.js';
import { DEFAULT_WATCH_CHECK_IN_PROMPT } from '../watch-check-in-prompt.js';
import { sentToAll, sentToSystemPrompt } from './sent.js';
import type { PromptEntry } from './types.js';

const agent = (
  e: Pick<PromptEntry, 'id' | 'title' | 'default'> & Partial<PromptEntry>,
): PromptEntry => ({
  group: 'Chat agent',
  readBy: 'Read by the chat agent',
  slots: [],
  sentTo: sentToAll(),
  owner: 'patch',
  ...e,
});

const denial = (
  e: Pick<PromptEntry, 'id' | 'title' | 'default'> & Partial<PromptEntry>,
): PromptEntry =>
  agent({ readBy: 'Returned to the chat agent when a call it made is refused', ...e });

export const AGENT_ENTRIES: readonly PromptEntry[] = [
  agent({
    id: 'agent.tools-guidance',
    title: 'Patch tools guidance',
    readBy: "Appended to the agent's system prompt on every turn",
    default: `# Patch tools

You are running inside patch, which adds its own tools alongside the built-in
ones. They are deferred: you are given their names but not their schemas, so
load one with ToolSearch (\`select:mcp__patch__<name>\`) before calling it.

Reach for them in these situations, in preference to a built-in that looks
similar:

- To put an image, screenshot, diagram, chart or rendered page in front of the
  user, use \`view_file\` — never \`Read\`. \`Read\` pulls the file into your own
  context and shows the user a collapsed row, so they never see the picture.
  \`view_file\` puts it on their screen and returns only a short ack.
- To hand the user a file you made — a Word, Excel or PowerPoint document, a CSV, a
  zip — call \`view_file\` on it: it shows as a download card in the chat, so
  they never have to go and find it on disk.
- To point the user at a file or folder that already lives on this machine —
  somewhere outside the chat folder, or too big to copy — use \`link_file\`. It
  shows the path as a card they can open or reveal in Finder, and copies
  nothing.
- To hand the user a page they will work with rather than glance at — a report,
  a dashboard, a live result — write the HTML and publish it with
  \`patch_artifact\`. It opens in a side panel and republishing the same path
  replaces it in place.
- To show the user a design they will react to — a layout, a mockup, a change
  to an app screen — start a Pad with \`patch_pad_create\` rather than
  describing it: they edit it directly and their changes come back to this chat
  as a message. Answer with \`patch_pad_reply\`; keep the Pad current with
  \`patch_pad_update\`. Changes they have made but not sent are yours to take
  with \`patch_pad_collect\` — do not ask them to press Send.
- To reach the user when they are not already reading the conversation — a long
  build finished, a watched condition tripped — use \`patch_notify\`. Do not use
  it to reply to a turn they just sent. A snoozed chat is one the user is not
  watching until it is unsnoozed: \`patch_notify\` still reaches them, so use it
  for anything they need to see.
- For a sub-task you want run on its own — scoped research, a chunk of a
  larger job — use \`patch_agent\`, not a native subagent tool and not
  \`patch_spawn\` (that makes a chat the user has to deal with). It is a
  Patch-owned child of this chat and returns its result directly to you.
- If patch restarts your session, every background process you started — shell
  commands, watchers, \`patch_agent\` children — was killed with it. Do not
  assume one is still running: check, and start it again if you need it.

Everything else is ordinary: patch does not replace the agent's own file
editing or process spawning.`,
    allowEmpty: true,
    sentTo: sentToSystemPrompt(),
  }),
  agent({
    id: 'agent.system-prompt',
    title: 'System prompt replacement',
    readBy: "Replaces the agent's own system prompt when written; empty adds nothing",
    default: '',
    allowEmpty: true,
    sentTo: sentToSystemPrompt('Only when you have written one'),
  }),
  agent({
    id: 'agent.manager-prompt',
    title: 'Manager prompt',
    readBy: "Appended to the Manager's system prompt",
    default: DEFAULT_MANAGER_PROMPT,
    sentTo: sentToSystemPrompt('Only on the Manager chat'),
  }),
  agent({
    id: 'agent.subagent-reply',
    title: 'Subagent: how its reply is delivered',
    readBy: "Appended to a patch_agent child's system prompt",
    default: `Your final reply is delivered to the chat that started you automatically.`,
    sentTo: sentToSystemPrompt('Only on a subagent started with patch_agent'),
  }),
  agent({
    id: 'agent.codex-skill-catalogue',
    title: 'Skill list for Codex',
    readBy: 'Sent to Codex ahead of its turn, which cannot discover Claude skills itself',
    default: `Project and host skills (from .claude/skills). When the user types /<name> or the task matches one, read its SKILL.md at the path given and follow it.`,
    sentTo: { providers: ['codex'], condition: 'Only when the folder has skills' },
  }),
  agent({
    id: 'agent.question-expired',
    title: 'A question went unanswered',
    readBy: 'Returned to the agent when a question it asked times out',
    default: DEFAULT_QUESTION_EXPIRED_PROMPT,
    slots: [{ name: 'seconds', meaning: 'how long the question waited', required: false }],
  }),
  agent({
    id: 'agent.watch-check-in',
    title: 'Check-in on a background task',
    readBy: 'Sent to the agent periodically while a background task (patch_watch) runs',
    default: DEFAULT_WATCH_CHECK_IN_PROMPT,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: false },
      { name: 'running', meaning: 'how long it has been running', required: false },
      { name: 'lastOutput', meaning: 'the last line it printed', required: false },
      { name: 'taskId', meaning: 'the task id', required: false },
    ],
  }),
  agent({
    id: 'watch.killed',
    title: 'Background task killed',
    readBy: 'Sent to the agent when a background task was killed and not re-run',
    default: `"{description}" was killed because {cause}, and has NOT been re-run. Command: {command}. Last output:
{tail}
Call patch_watch_output("{taskId}") for the full output. Decide whether to run it again.`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      { name: 'cause', meaning: 'why it was killed', required: true },
      { name: 'command', meaning: 'the command it ran', required: true },
      { name: 'tail', meaning: 'its last output, or (none)', required: true },
      { name: 'taskId', meaning: 'the task id', required: true },
    ],
  }),
  agent({
    id: 'watch.rerun-failed',
    title: 'Background task: re-run failed',
    readBy: 'Sent to the agent when a reboot killed a task and the automatic re-run failed',
    default: `"{description}" was killed by a reboot and the automatic re-run failed: {error}. Command: {command}.`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      { name: 'error', meaning: 'why the re-run failed', required: true },
      { name: 'command', meaning: 'the command it ran', required: true },
    ],
  }),
  agent({
    id: 'watch.restarted',
    title: 'Background task restarted',
    readBy: 'Sent to the agent when a task was restarted after a reboot',
    default: `"{description}" was restarted after a reboot (same command, {remaining} of its timeout left). No action needed. Task {taskId}.`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      { name: 'remaining', meaning: 'how much of its timeout is left', required: true },
      { name: 'taskId', meaning: 'the task id', required: true },
    ],
  }),
  agent({
    id: 'watch.timed-out',
    title: 'Background task timed out',
    readBy: 'Sent to the agent when a background task hit its timeout',
    default: `"{description}" timed out after {after} and was killed. Command: {command}. Call patch_watch_output("{taskId}") to read its output.`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      { name: 'after', meaning: 'its timeout', required: true },
      { name: 'command', meaning: 'the command it ran', required: true },
      { name: 'taskId', meaning: 'the task id', required: true },
    ],
  }),
  agent({
    id: 'watch.match',
    title: 'Background task printed a matching line',
    readBy: 'Sent to the agent when a running task prints lines matching its wake pattern',
    default: `"{description}" printed {lines} matching /{pattern}/ and is still running (task {taskId}):
{shown}{more}`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      { name: 'lines', meaning: 'a line, or how many lines', required: true },
      { name: 'pattern', meaning: 'the wake pattern', required: true },
      { name: 'taskId', meaning: 'the task id', required: true },
      { name: 'shown', meaning: 'the matching lines', required: true },
      { name: 'more', meaning: 'how many more matched, when not all are shown', required: false },
    ],
  }),
  agent({
    id: 'watch.match-more',
    title: 'Background task: more matches than shown',
    readBy: 'Added to a matching-lines message when more lines matched than it shows',
    default: `
(+{count} more matching lines)`,
    slots: [{ name: 'count', meaning: 'how many more matched', required: true }],
    sentTo: sentToAll('Only when more lines matched than are shown'),
  }),
  agent({
    id: 'watch.finished',
    title: 'Background task finished',
    readBy: 'Sent to the agent when a background task finishes',
    default: `"{description}" {summary}. Command: {command}. Call patch_watch_output("{taskId}") to read its output.`,
    slots: [
      { name: 'description', meaning: 'what the task was started for', required: true },
      {
        name: 'summary',
        meaning: 'how it ended: finished (exit 1), killed by a signal',
        required: true,
      },
      { name: 'command', meaning: 'the command it ran', required: true },
      { name: 'taskId', meaning: 'the task id', required: true },
    ],
  }),
  denial({
    id: 'denial.auto-bash',
    title: 'Refused: auto mode could not approve a Bash command',
    default: `Not run: auto mode could not approve this Bash command and nobody is available to decide. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.`,
  }),
  denial({
    id: 'denial.auto-bash.reason',
    title: "Refused: the classifier's own reason",
    default: `

Classifier response: {reason}`,
    slots: [{ name: 'reason', meaning: "the classifier's reason", required: true }],
    sentTo: sentToAll('Only when the classifier gave a reason'),
  }),
  denial({
    id: 'denial.subagent',
    title: 'Refused: a subagent needs a decision',
    default: `Not run: you are a subagent and nobody is available to approve or answer this. It was denied, not approved. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your final reply what you needed and why, so your parent can decide.`,
  }),
  denial({
    id: 'denial.approval-expired',
    title: 'Refused: an approval timed out',
    default: `Not approved: the approval request timed out after 60 minutes without an answer. The user did not refuse — nobody saw it, and this chat may be unattended. Do not retry the same call blind. Carry on without it where the work does not depend on it, and say plainly in your report that it was skipped.`,
  }),
  denial({
    id: 'denial.question-superseded',
    title: 'A question answered by a message',
    default: `No answer through this tool: the user replied with a message instead of picking an option. That message is the next user turn in this conversation — read it and take it as the answer. Do not assume any of the options you offered, and do not ask the same question again.`,
  }),
  denial({
    id: 'denial.permission-stopped',
    title: 'Refused: the user stopped the turn',
    default: `Not approved: the user stopped this turn while the request was still outstanding. They did not refuse the call itself — the turn is over. Stop work here; do not retry it or start anything else.`,
  }),
  denial({
    id: 'denial.question-cancelled',
    title: 'A question the user cancelled',
    default: `No answer: the user cancelled this question without picking an option. This is not a refusal of your plan — they are declining to answer, not telling you to stop. Continue the turn and use your own judgement on anything you can decide yourself. Only stop and come back to them if what is next is genuinely something only they can resolve: an ambiguity you cannot settle any other way, or a step that is destructive, irreversible, spends money, or otherwise affects the real world.`,
  }),
  denial({
    id: 'denial.user-reason',
    title: 'Refused: the user gave a reason',
    default: `The user denied this and said: {reason}`,
    slots: [{ name: 'reason', meaning: 'what the user wrote', required: true }],
  }),
  denial({
    id: 'denial.doc-mode',
    title: 'Refused: editing a document open in suggest or comment mode',
    default: `This document is open in {mode} mode — direct {tool} is refused. Use {instead} instead, or ask the user to switch the document back to Change mode.`,
    slots: [
      { name: 'mode', meaning: 'suggest or comment', required: true },
      { name: 'tool', meaning: 'the editing tool it used', required: true },
      { name: 'instead', meaning: 'the tool(s) to use instead', required: true },
    ],
  }),
  denial({
    id: 'denial.detach',
    title: 'Refused: nohup, setsid or disown',
    default: `nohup/setsid/disown will not make this outlive the turn: the turn runs in a systemd scope that is torn down when the turn ends (a cgroup kill), taking every process in it. Use patch_watch(command, description, timeoutSec) instead — the host owns the process, it survives the turn, and patch_watch_output shows what it has printed so far (e.g. an \`aws sso login --use-device-code\` URL and code). A plain \`&\` that only needs to live within this turn is fine.`,
  }),
  denial({
    id: 'denial.background-tool',
    title: 'Refused: native background running',
    default: `{tool}'s run_in_background is disabled. The SDK spawns that process INSIDE its own process tree, so the host never gets a real pid for it — only an inherited output file it can find indirectly (via lsof) — which means it can't be killed reliably and can't survive a host restart (backgroundTaskStats.ts). Use patch_watch(command, description) instead: the host spawns it directly, holds a real pid, can kill it outright, re-attaches to it across a restart, and delivers a message into this chat when it finishes.`,
    slots: [{ name: 'tool', meaning: 'the tool that was refused', required: true }],
  }),
];
