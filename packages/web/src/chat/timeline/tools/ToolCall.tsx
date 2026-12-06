import type { JSX } from 'react';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { todoCardItems, labelForRun, toolSource } from '@patch/wire';
import { parseAskHuman, sendToCall } from '@patch/wire';
import { useChatStore } from '../../../stores/chatStore.js';
import { useSkillTarget } from '../../../components/SkillRef.js';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { Markdown } from '../../../components/Markdown.js';
import { AskHumanCard } from '../../../components/AskHumanCard.js';
import { failureText, toolCallSummary } from '../../../lib/toolSummary.js';
import { toolLabel } from '../../../lib/toolsCatalog.js';
import { CalendarClock, ExternalLink } from 'lucide-react';
import {
  ToolDisclosure,
  boxTime,
  cancelRequested,
  requestToolCancel,
  type ToolBoxState,
} from '../../../components/ToolDisclosure.js';
import { TodoCard } from '../MessageAttachments.js';
import { SentToCard } from '../NoticeLines.js';
import { chatNameOf, isQuestionTool, turnStartOf } from '../timelineShared.js';
import { DelegateToolCall } from './DelegateToolCall.js';
import { EditToolCall } from './EditToolCall.js';
import { LinkFileCard, linkFilePayload } from './LinkFileCard.js';
import { ViewFileCard, viewFilePayload } from './ViewFileCard.js';
import { jobCallRow } from './jobAcks.js';
import { isEditToolCall, isFileWriteTool } from './toolKinds.js';
import { ToolFields } from './toolResult.js';

// Tool calls render COLLAPSED by default (spec/14 ## Main chat panel: "Tool
// calls: collapsed by default with one-line summary; click to expand full args
// + result"). File-edit tools expand to a read-only unified diff (spec/14
// "Diffs: inline unified diff view for file-edit tools").
export function ToolCall({
  entry,
  result,
  chatId,
}: {
  entry: ChatEventEntry;
  /** This call's own tool_result, folded into the same row (spec/14). */
  result?: ChatEventEntry;
  chatId: string;
}): JSX.Element {
  const args = (entry.toolArgs ?? {}) as Record<string, unknown>;
  const isEdit = isEditToolCall(entry);
  // Open means no result yet and the call id is still in the chat's open-call set. Keyed on this call, not chat-wide activity, so a cancelled call stops ticking when a later queued turn runs.
  const isCallOpen = useChatStore((s) => {
    const callId = entry.callId;
    return !!callId && !!s.chats[chatId]?.openCallIds?.includes(callId);
  });
  // The clock runs from the wire's `startedAt`, so reopening a chat does not restart it. No clock for a question or a call still awaiting approval: neither is running.
  const awaitingApproval = useChatStore((s) => {
    const args = JSON.stringify(entry.toolArgs ?? {});
    return !!s.chats[chatId]?.pendingPermissions.some(
      (p) => p.tool === entry.tool && JSON.stringify(p.args ?? {}) === args,
    );
  });
  const ownLabel = useChatStore((s) => {
    const id = entry.callId;
    return id === undefined ? undefined : s.toolRunSummaries[chatId]?.[id];
  });
  // The whole turn's clock, shown beside the call's own: the per-call timer
  // restarts with every call, so a long run of short calls never reads as long.
  const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
  const runningSince =
    !result && isCallOpen && !awaitingApproval && !isQuestionTool(entry.tool)
      ? { at: entry.startedAt, turn: turnSince }
      : undefined;

  // spec/14 § Tool calls — `view_file` exists to SHOW the user a file, so its
  // row is the file itself rather than a disclosure that has to be opened.
  // Matched on the label so it works whether the stream carries the bare name
  // or the `mcp__patch__` id. A result that ISN'T a valid ack (an error, say)
  // falls through to the ordinary row — no empty frame, no fallback.
  if (entry.tool && toolLabel(entry.tool) === 'view_file' && result) {
    const view = viewFilePayload(result.toolResult);
    if (view) return <ViewFileCard view={view} chatId={chatId} />;
  }
  // `link_file` points at a file on the host's disk: a card with its path and
  // open / reveal buttons, nothing uploaded. Same rule — an error result falls
  // through to the ordinary row.
  if (entry.tool && toolLabel(entry.tool) === 'link_file' && result) {
    const link = linkFilePayload(result.toolResult);
    if (link) return <LinkFileCard link={link} chatId={chatId} />;
  }

  // One-line summary, derived the same way a collapsed run labels its calls. A file edit names its path (the click target for its diff). A lone call is a run of one, so the host narrates it too.
  const aiLabel = !isEdit ? labelForRun(ownLabel, [entry.callId])?.summary : null;
  const settled = result !== undefined || runningSince === undefined;
  const summary = isEdit
    ? `${settled ? 'Edited' : 'Editing'} ${String(args.file_path)}`
    : entry.tool === 'TaskStop'
      ? `${settled ? 'Stopped' : 'Stopping'} task ${String(args['task_id'] ?? args['taskId'] ?? '')}`
      : (aiLabel ?? toolCallSummary(entry.tool, entry.toolArgs, chatNameOf, settled));
  const boxState: ToolBoxState = result?.toolIsError
    ? 'failed'
    : runningSince !== undefined
      ? 'working'
      : 'done';
  const box = {
    state: boxState,
    source: toolSource(entry.tool),
    time: boxTime(entry.startedAt ?? entry.at),
  };

  // spec/14 ## Main chat panel — the agent's plan is a checklist card with a
  // marker per step, not a "Updating the todo list" row. Args that are not a
  // todo list fall through to the ordinary row.
  const todoItems = entry.tool === 'TodoWrite' ? todoCardItems(entry.toolArgs) : null;
  if (todoItems) return <TodoCard items={todoItems} />;

  // `patch_notify` renders as a box with the message and a tappable `deepLink` row.
  // `patch_ask_human` is the agent blocked on the user, so its row is the card; args not in its shape fall through.
  const askHuman =
    entry.tool && toolLabel(entry.tool) === 'patch_ask_human'
      ? parseAskHuman(entry.toolArgs)
      : null;
  if (askHuman)
    return (
      <AskHumanCard
        task={askHuman.task}
        chatId={chatId}
        {...(askHuman.why ? { why: askHuman.why } : {})}
      />
    );

  // A message to another chat is one "Sent to <chat>" card: the text that
  // went, and the chat's name opening it. A refused send says so on the card.
  const sendTo = sendToCall(entry.tool, entry.toolArgs);
  if (sendTo) {
    return (
      <SentToCard
        chatId={sendTo.chatId}
        parentChatId={chatId}
        message={sendTo.message}
        {...(result?.toolIsError ? { failed: true } : {})}
      />
    );
  }

  if (entry.tool && toolLabel(entry.tool) === 'patch_notify') {
    const message = typeof args['message'] === 'string' ? args['message'] : '';
    const importance = typeof args['importance'] === 'string' ? args['importance'] : 'normal';
    const deepLink =
      typeof args['deepLink'] === 'string' && args['deepLink'] ? args['deepLink'] : null;
    return (
      <ToolDisclosure
        testid="notify-box"
        variant="tool-call-notify"
        state="done"
        summary="Sent you a notification"
        source={`Notifications · ${importance}`}
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-importance': importance, ...(deepLink ? { 'data-deeplink': 'true' } : {}) }}
        extra={
          <>
            {message ? (
              <div className="tool-call-notify-message" data-testid="notify-message">
                <Markdown content={message} />
              </div>
            ) : null}
            {deepLink ? (
              <a
                className="tool-call-deeplink"
                href={deepLink}
                target="_blank"
                rel="noreferrer"
                data-testid="tool-call-deeplink"
              >
                <ExternalLink size={13} aria-hidden />
                {deepLink}
              </a>
            ) : null}
          </>
        }
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // A `patch_job_*` call changes what runs on a schedule and is not re-readable from the transcript, so its row names the change and links to the job.
  const jobRow = jobCallRow(entry.tool, args, result?.toolResult);
  if (jobRow) {
    return (
      <ToolDisclosure
        testid="tool-call"
        variant="tool-call-job"
        state={result?.toolIsError ? 'failed' : 'done'}
        summary={jobRow.name ? `${jobRow.verb}: ${jobRow.name}` : jobRow.verb}
        source={jobRow.trigger ? `Jobs · ${jobRow.trigger}` : 'Jobs'}
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-job': 'true' }}
        extra={
          jobRow.jobId ? (
            <OpenableLink
              className="tool-call-job-link"
              to={`/jobs/${jobRow.jobId}`}
              opens={{ kind: 'page', page: 'job', jobId: jobRow.jobId }}
              onClick={(e) => {
                e.preventDefault();
                useLayoutStore
                  .getState()
                  .openTab(
                    { kind: 'page', page: 'job', jobId: jobRow.jobId! },
                    { placement: 'tab' },
                  );
              }}
              data-testid="tool-call-job-link"
            >
              <CalendarClock size={13} aria-hidden />
              Open job
            </OpenableLink>
          ) : undefined
        }
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // spec/14 § Main chat panel — Delegate tool row: a `patch_delegate` call is
  // the one tool row that never collapses to the ordinary one-liner — it
  // carries a live status pill and an "Open transcript" link instead.
  if (
    entry.tool &&
    (toolLabel(entry.tool) === 'patch_agent' || toolLabel(entry.tool) === 'patch_delegate')
  ) {
    return (
      <DelegateToolCall
        chatId={chatId}
        args={args}
        result={result}
        summary={summary}
        time={box.time}
      />
    );
  }

  // A `Skill` call invoked a named skill from `.claude/skills` — the row names
  // it and, where the file is reachable, links straight to its `SKILL.md` (the
  // same Edit-link mechanism the Jobs view's Skill field already offers —
  // `resolveSkillLink`, `openFileInBrowser`). Split into its own component
  // because it needs its own `useQuery` for that folder's skills, which must
  // not run for every other tool call in the transcript.
  if (entry.tool === 'Skill') {
    return <SkillToolCall chatId={chatId} args={args} summary={summary} time={box.time} />;
  }

  // A `Monitor` call arms a background watcher that outlives this turn, so the
  // row names what it watches and shows the command whose stdout lines become
  // events. Its standing state is a row in the background task bar above the
  // transcript (spec/14 § Main chat panel — Background task bar).
  if (entry.tool === 'Monitor') {
    const description = typeof args['description'] === 'string' ? args['description'] : '';
    const command = typeof args['command'] === 'string' ? args['command'] : '';
    return (
      <ToolDisclosure
        testid="tool-call"
        variant="tool-call-monitor"
        state="working"
        summary={`Watching ${description || command}`}
        source="Terminal"
        time={boxTime(entry.startedAt ?? entry.at)}
        attrs={{ 'data-monitor': 'true' }}
        extra={<code className="tool-call-monitor-command">{command}</code>}
        detail={<ToolFields value={entry.toolArgs} />}
      />
    );
  }

  // The summary opens the docked diff editor for every file in the same edit; the chevron toggles an inline read-only diff. The two are independent.
  if (isEdit) {
    const filePath = String(args.file_path);
    const oldStr = typeof args.old_string === 'string' ? args.old_string : '';
    const newStr = typeof args.new_string === 'string' ? args.new_string : '';
    return (
      <EditToolCall
        chatId={chatId}
        filePath={filePath}
        oldStr={oldStr}
        newStr={newStr}
        summary={summary}
        time={box.time}
      />
    );
  }

  // A call that failed says why under its header, without opening the box.
  const failure = result?.toolIsError ? failureText(result.toolResult) : undefined;

  // Collapsed the row still reads as the call; expanded it shows the args it
  // was made with AND what came back, since those are two halves of one event.
  return (
    <ToolDisclosure
      {...(entry.callId ? { openKey: entry.callId } : {})}
      testid="tool-call"
      summary={summary}
      {...box}
      {...(runningSince !== undefined ? { runningSince } : {})}
      {...(runningSince !== undefined && entry.tool === 'Bash' && entry.callId
        ? { onCancel: () => requestToolCancel(chatId, entry.callId!) }
        : {})}
      {...(result?.toolIsError && entry.callId && cancelRequested.has(entry.callId)
        ? { cancelledChip: true }
        : {})}
      {...(failure !== undefined
        ? {
            extra: (
              <div className="tool-call-failure" data-testid="tool-call-failure">
                {failure}
              </div>
            ),
          }
        : {})}
      detail={
        <>
          <ToolFields value={entry.toolArgs} />
          {result ? (
            <div className="tool-result-inline" data-testid="tool-call-result">
              {isFileWriteTool(entry.tool) && !result.toolIsError ? (
                // The tool's own reply is addressed to the model ("no need to
                // Read it back"); a person gets the outcome. Errors stay raw.
                <span className="tool-field-scalar">
                  {typeof args['file_path'] === 'string' ? `Saved ${args['file_path']}` : 'Saved'}
                </span>
              ) : (
                <ToolFields value={result.toolResult} />
              )}
            </div>
          ) : null}
        </>
      }
    />
  );
}

/**
 * The row for a `Skill` tool call: names the skill and, where its `SKILL.md`
 * is reachable through a chat on the same (host, folder), makes the row a
 * link to it — same containment rule and same `resolveSkillLink` the Jobs
 * view's Skill field already uses, so a skill living outside this chat's
 * folder (a host-wide one) states why instead of offering a link that
 * would 404. The tooltip is the skill's own frontmatter `description:`,
 * fetched alongside its path via `GET /api/skills`.
 */
function SkillToolCall({
  chatId,
  args,
  summary,
  time,
}: {
  chatId: string;
  args: Record<string, unknown>;
  summary: string;
  time: string | undefined;
}): JSX.Element {
  const skillName = typeof args['skill'] === 'string' ? args['skill'] : '';
  const { target, description, open } = useSkillTarget(chatId, skillName);
  return (
    <ToolDisclosure
      testid="tool-call"
      variant="tool-call-skill"
      state="done"
      summary={summary}
      source="Skills"
      time={time}
      attrs={{ 'data-skill': 'true' }}
      detail={
        target && !('reason' in target) ? (
          <button
            type="button"
            className="tool-call-skill-link link-btn"
            data-testid="tool-call-skill-link"
            title={description || undefined}
            onClick={open}
          >
            Open SKILL.md
          </button>
        ) : target && 'reason' in target ? (
          <span className="tool-call-skill-reason" data-testid="tool-call-skill-unavailable">
            {target.reason}
          </span>
        ) : (
          <span className="tool-field-scalar">{description || skillName}</span>
        )
      }
    />
  );
}
