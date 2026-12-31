import React from 'react';
import { AskHumanCard } from './AskHumanCard';
import { DeepLinkRow, OpenFileRow, ToolCodeText, ToolTurnClock } from './toolParts';
import { editedFile } from '../../../lib/fileLink';
import { type ChatEventEntry, isTurnOpen, useChatStore } from '@patch/client';
import { DelegateToolCallItem } from './DelegateToolCallItem';
import { LinkFileCard, ViewFileCard } from './FileCards';
import { ReadStrip } from './ReadStrip';
import { SentToCard } from './AgentCards';
import { SkillToolCallItem } from './SkillToolCallItem';
import { TodoCard } from './TodoCard';
import { ToolBox, boxTime } from '../../ToolBox';
import { ToolResultBody } from './ToolResultBody';
import { UnifiedDiff, diffFromToolCall } from '../../UnifiedDiff';
import { copyableText } from '../../../lib/messageText';
import {
  labelForRun,
  parseAskHuman,
  sendToCall,
  todoCardItems,
  toolLabel,
  toolSource,
} from '@patch/wire';
import { linkFilePayload, viewFilePayload } from './helpers';
import { showMessageActions } from '../../MessageActions';
import { readFiles, toolCallSummary } from '@patch/wire/rows';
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
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId) || undefined;
  // Cards for delegate / view_file / link_file / TodoWrite / ask_human / send_to / Skill calls. An invalid
  // ack or args fall through to the ordinary row. Hooks live only above the branches; the ordinary
  // row is its own component.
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
  if (linkFile) return <LinkFileCard link={linkFile} hostId={hostId} />;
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
  return <PlainToolCall chatId={chatId} entry={entry} result={result} hostId={hostId} />;
}

// The ordinary row. Its own component so its hooks never sit behind the card branches above, which
// flip when the result arrives (a view_file call is a plain row until its ack lands).
function PlainToolCall({
  chatId,
  entry,
  result,
  hostId,
}: {
  chatId: string;
  entry: ChatEventEntry;
  result?: ChatEventEntry;
  hostId: string | undefined;
}): React.ReactElement {
  const diff = diffFromToolCall(entry.tool, entry.toolArgs);
  const edited = editedFile(entry.tool, entry.toolArgs);
  // A lone call is a run of one: the host narrates it, so it is never a bare static row.
  const ownLabel = useChatStore((s) => {
    const id = entry.callId;
    return id === undefined ? undefined : s.toolRunSummaries[chatId]?.[id];
  });
  const turnOpen = useChatStore((s) => isTurnOpen(s.chats[chatId]));
  // In progress = no result yet while the turn is open.
  const inFlight = !result && turnOpen;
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
        inFlight && turnSince !== undefined ? <ToolTurnClock turnSince={turnSince} /> : undefined
      }
      extra={
        deepLink ? (
          <DeepLinkRow deepLink={deepLink} />
        ) : edited && hostId ? (
          <OpenFileRow hostId={hostId} path={edited.path} at={edited.at} />
        ) : undefined
      }
      glance={(expand) => (
        <ReadStrip
          hostId={hostId}
          files={readFiles([{ call: entry, result }], chatId, () => turnOpen)}
          onMore={expand}
        />
      )}
    >
      {diff ? <UnifiedDiff pairs={diff} /> : <ToolCodeText value={entry.toolArgs} />}
      {result ? <ToolResultBody chatId={chatId} value={result.toolResult} /> : null}
    </ToolBox>
  );
}
