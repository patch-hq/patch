import React from 'react';
import { AskHumanCard } from './AskHumanCard';
import {
  CancelCommandButton,
  CancelledChip,
  DeepLinkRow,
  ToolCodeText,
  ToolElapsed,
  cancelRequested,
} from './toolParts';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { DelegateToolCallItem } from './DelegateToolCallItem';
import { LinkFileCard, ViewFileCard } from './FileCards';
import { SentToCard } from './AgentCards';
import { SkillToolCallItem } from './SkillToolCallItem';
import { TodoCard } from './TodoCard';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolResultBody } from './ToolResultBody';
import { UnifiedDiff, diffFromToolCall } from '../../UnifiedDiff';
import { copyableText } from '../../../lib/messageText';
import { isTurnOpen } from '../../../stores/types';
import { labelForRun, parseAskHuman, sendToCall, todoCardItems, toolSource } from '@patch/wire';
import { linkFilePayload, viewFilePayload } from './helpers';
import { showMessageActions } from '../../MessageActions';
import { toolCallSummary } from '@patch/wire/rows';
import { toolLabel } from '../../../lib/toolsCatalog';
import { turnStartOf } from '@patch/wire';

export function ToolCallItem({
  chatId,
  entry,
  result,
  sendTargets,
}: {
  chatId: string;
  entry: ChatEventEntry;
  /** This call's own tool_result, folded into the same row (spec/15). */
  result?: ChatEventEntry;
  /** The same message also went to these chats (a grouped "Sent to" card). */
  sendTargets?: readonly { chatId: string; failed: boolean }[];
}): React.ReactElement {
  // Cards for delegate / view_file / link_file / TodoWrite / ask_human / send_to / Skill calls. An invalid
  // ack or args fall through to the ordinary row. Each branch is stable per entry, so the hooks below
  // are never skipped conditionally.
  if (
    entry.tool &&
    (toolLabel(entry.tool) === 'patch_agent' || toolLabel(entry.tool) === 'patch_delegate')
  ) {
    return <DelegateToolCallItem chatId={chatId} entry={entry} result={result} />;
  }
  const viewFile =
    entry.tool && toolLabel(entry.tool) === 'view_file' && result
      ? viewFilePayload(result.toolResult)
      : null;
  if (viewFile) return <ViewFileCard view={viewFile} />;
  const linkFile =
    entry.tool && toolLabel(entry.tool) === 'link_file' && result
      ? linkFilePayload(result.toolResult)
      : null;
  if (linkFile) return <LinkFileCard link={linkFile} />;
  const todoItems = entry.tool === 'TodoWrite' ? todoCardItems(entry.toolArgs) : null;
  if (todoItems) return <TodoCard items={todoItems} />;
  const askHuman =
    entry.tool && toolLabel(entry.tool) === 'patch_ask_human'
      ? parseAskHuman(entry.toolArgs)
      : null;
  if (askHuman) return <AskHumanCard task={askHuman.task} why={askHuman.why} />;
  const sendTo = sendToCall(entry.tool, entry.toolArgs);
  if (sendTo) {
    return (
      <SentToCard
        chatId={sendTo.chatId}
        message={sendTo.message}
        failed={result?.toolIsError === true}
        {...(sendTargets ? { extraTargets: sendTargets } : {})}
      />
    );
  }
  const skillName =
    entry.tool === 'Skill' && entry.toolArgs && typeof entry.toolArgs === 'object'
      ? (entry.toolArgs as Record<string, unknown>)['skill']
      : undefined;
  if (typeof skillName === 'string' && skillName !== '') {
    return <SkillToolCallItem chatId={chatId} skill={skillName} entry={entry} result={result} />;
  }
  const diff = diffFromToolCall(entry.tool, entry.toolArgs);
  // A lone call is a run of one: the host narrates it, so it is never a bare static row.
  const ownLabel = useChatStore((s) => {
    const id = entry.callId;
    return id === undefined ? undefined : s.toolRunSummaries[chatId]?.[id];
  });
  const turnOpen = useChatStore((s) => isTurnOpen(s.chats[chatId]));
  // In progress = no result yet while the turn is open; the start stamp only feeds the elapsed timer.
  const inFlight = !result && turnOpen;
  const runningSince = inFlight ? entry.startedAt : undefined;
  const phrase =
    labelForRun(ownLabel, [entry.callId])?.summary ??
    toolCallSummary(entry.tool, entry.toolArgs, undefined, !inFlight);
  const turnSince = useChatStore((s) => turnStartOf(s.timelines[chatId]));
  // A patch_notify deepLink is a tappable row on the collapsed box (spec/09 § `### push`).
  const deepLink =
    entry.tool === 'patch_notify' &&
    entry.toolArgs &&
    typeof entry.toolArgs === 'object' &&
    typeof (entry.toolArgs as Record<string, unknown>)['deepLink'] === 'string'
      ? ((entry.toolArgs as Record<string, unknown>)['deepLink'] as string)
      : null;
  const cancelled = result?.toolIsError && entry.callId && cancelRequested.has(entry.callId);
  return (
    <ToolBox
      testID="tool-call"
      state={result?.toolIsError ? 'failed' : inFlight ? 'working' : 'done'}
      summary={phrase}
      source={toolSource(entry.tool)}
      time={boxTime(entry.startedAt)}
      onLongPress={() => showMessageActions(copyableText(entry) ?? '')}
      accessibilityLabel={`Tool call ${entry.tool ?? ''} — tap to expand`}
      right={
        inFlight ? (
          <>
            {runningSince !== undefined ? (
              <ToolElapsed since={runningSince} turnSince={turnSince} />
            ) : null}
            {entry.tool === 'Bash' && entry.callId ? (
              <CancelCommandButton chatId={chatId} callId={entry.callId} />
            ) : null}
          </>
        ) : cancelled ? (
          <CancelledChip />
        ) : undefined
      }
      extra={deepLink ? <DeepLinkRow deepLink={deepLink} /> : undefined}
    >
      {diff ? <UnifiedDiff pairs={diff} /> : <ToolCodeText value={entry.toolArgs} />}
      {result ? <ToolResultBody chatId={chatId} value={result.toolResult} /> : null}
    </ToolBox>
  );
}
