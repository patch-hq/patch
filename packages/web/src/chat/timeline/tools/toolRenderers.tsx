import type { JSX } from 'react';
import { CalendarClock, ExternalLink } from 'lucide-react';
import { parseAskHuman, sendToCall, todoCardItems } from '@patch/wire';
import type { ChatEventEntry } from '../../../stores/chatStore.js';
import { AskHumanCard } from '../../../components/AskHumanCard.js';
import { Markdown } from '../../../components/Markdown.js';
import { OpenableLink } from '../../../components/OpenableLink.js';
import { useSkillTarget } from '../../../components/SkillRef.js';
import { ToolDisclosure, boxTime } from '../../../components/ToolDisclosure.js';
import { toolLabel } from '../../../lib/toolsCatalog.js';
import { useLayoutStore } from '../../../stores/layoutStore.js';
import { TodoCard } from '../MessageAttachments.js';
import { SentToCard } from '../NoticeLines.js';
import { DelegateToolCall } from './DelegateToolCall.js';
import { LinkFileCard, linkFilePayload } from './LinkFileCard.js';
import { ViewFileCard, viewFilePayload } from './ViewFileCard.js';
import { JOB_CALL_VERBS, jobCallRow } from './jobAcks.js';
import { ToolFields } from './toolResult.js';

export interface ToolCardProps {
  entry: ChatEventEntry;
  result: ChatEventEntry | undefined;
  chatId: string;
  args: Record<string, unknown>;
  summary: string;
  time: string | undefined;
}

interface ToolRenderer {
  /** The call's whole row. Null when the call is not in this tool's shape: it then renders as an ordinary row. */
  card?: (p: ToolCardProps) => JSX.Element | null;
  /** The call's own row is what is shown, so its result is never drawn as a second row. */
  ownsRow?: (entry: ChatEventEntry) => boolean;
  summary?: (args: Record<string, unknown>, settled: boolean) => string;
  /** A running call can be cancelled from its row. */
  cancellable?: boolean;
  /** "Always allow" is stored for the host rather than the session. */
  allowStoredForHost?: boolean;
}

const always = (): boolean => true;

function NotifyCard({ entry, args }: ToolCardProps): JSX.Element {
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

function JobCard({ entry, result, args }: ToolCardProps): JSX.Element | null {
  const jobRow = jobCallRow(entry.tool, args, result?.toolResult);
  if (!jobRow) return null;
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
                .openTab({ kind: 'page', page: 'job', jobId: jobRow.jobId! }, { placement: 'tab' });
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

function MonitorCard({ entry, args }: ToolCardProps): JSX.Element {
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

/** Its own component: the skills query must not run for every other tool call in the transcript. */
function SkillCard({ chatId, args, summary, time }: ToolCardProps): JSX.Element {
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

const delegate: ToolRenderer = {
  ownsRow: always,
  card: ({ entry, chatId, args, result, summary, time }) => (
    <DelegateToolCall
      chatId={chatId}
      callId={entry.callId}
      args={args}
      result={result}
      summary={summary}
      time={time}
    />
  ),
};

const job: ToolRenderer = { card: (p) => <JobCard {...p} /> };

/** How each tool draws its call, keyed by tool label (the bare name or its `mcp__patch__` id). */
const RENDERERS: Record<string, ToolRenderer> = {
  view_file: {
    ownsRow: always,
    card: ({ result, chatId }) => {
      const view = result && viewFilePayload(result.toolResult);
      return view ? <ViewFileCard view={view} chatId={chatId} /> : null;
    },
  },
  link_file: {
    ownsRow: always,
    card: ({ result, chatId }) => {
      const link = result && linkFilePayload(result.toolResult);
      return link ? <LinkFileCard link={link} chatId={chatId} /> : null;
    },
  },
  TodoWrite: {
    ownsRow: (e) => todoCardItems(e.toolArgs) !== null,
    card: ({ entry }) => {
      const items = todoCardItems(entry.toolArgs);
      return items ? <TodoCard items={items} /> : null;
    },
  },
  patch_ask_human: {
    ownsRow: (e) => parseAskHuman(e.toolArgs) !== null,
    card: ({ entry, chatId }) => {
      const ask = parseAskHuman(entry.toolArgs);
      return ask ? (
        <AskHumanCard task={ask.task} chatId={chatId} {...(ask.why ? { why: ask.why } : {})} />
      ) : null;
    },
  },
  patch_send_to: {
    ownsRow: (e) => sendToCall(e.tool, e.toolArgs) !== null,
    card: ({ entry, result, chatId }) => {
      const send = sendToCall(entry.tool, entry.toolArgs);
      return send ? (
        <SentToCard
          chatId={send.chatId}
          parentChatId={chatId}
          message={send.message}
          {...(result?.toolIsError ? { failed: true } : {})}
        />
      ) : null;
    },
  },
  patch_notify: { ownsRow: always, card: (p) => <NotifyCard {...p} /> },
  patch_agent: delegate,
  patch_delegate: delegate,
  ...Object.fromEntries(Object.keys(JOB_CALL_VERBS).map((tool) => [tool, job])),
  Skill: { card: (p) => <SkillCard {...p} /> },
  Monitor: { card: (p) => <MonitorCard {...p} /> },
  Bash: { cancellable: true },
  TaskStop: {
    summary: (args, settled) =>
      `${settled ? 'Stopped' : 'Stopping'} task ${String(args['task_id'] ?? args['taskId'] ?? '')}`,
  },
  'Computer use': { allowStoredForHost: true },
};

export function rendererFor(tool: string | undefined): ToolRenderer | undefined {
  return tool ? RENDERERS[toolLabel(tool)] : undefined;
}

/** A call whose own row is the thing shown (a `view_file`, a notification, a plan card). */
export function toolOwnsRow(entry: ChatEventEntry): boolean {
  return entry.kind === 'tool_call' && rendererFor(entry.tool)?.ownsRow?.(entry) === true;
}
