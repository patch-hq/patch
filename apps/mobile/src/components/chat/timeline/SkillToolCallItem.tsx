import React from 'react';
import { type ChatEventEntry, useChatStore } from '../../../stores/chatStore';
import { ExternalLink } from 'lucide-react-native';
import { Pressable, Text } from 'react-native';
import { ToolBox, boxTime } from '../../ToolBox';
import { api } from '../../../api/rest';
import { editRoute } from '../../../lib/hostFiles';
import { resolveSkillEditTarget } from '../../../lib/jobEditor';
import { space, typography, useTheme } from '../../../lib/theme';
import { toolCallSummary } from '../../../lib/toolSummary';
import { useRouter } from 'expo-router';

/**
 * A `Skill` call's row: tapping opens the skill's SKILL.md in the file editor. A skill the host
 * can't point at, or a failed lookup, says why on the row rather than rendering a dead link.
 */
export function SkillToolCallItem({
  chatId,
  skill,
  entry,
  result,
}: {
  chatId: string;
  skill: string;
  entry: ChatEventEntry;
  result?: ChatEventEntry;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  const folder = useChatStore((s) => s.chats[chatId]?.folder ?? '');
  const hostId = useChatStore((s) => s.chats[chatId]?.hostId ?? '');
  const [paths, setPaths] = React.useState<Record<string, string> | undefined>(undefined);
  const [error, setError] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (folder.trim() === '' || hostId.trim() === '') return;
    let live = true;
    api
      .skills(folder, hostId)
      .then((r) => {
        if (live) setPaths(r.paths);
      })
      .catch((e: unknown) => {
        if (live) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [folder, hostId]);
  const summary = toolCallSummary(entry.tool, entry.toolArgs, undefined, true);
  const target = resolveSkillEditTarget({ skill, paths, hostId });
  // Until the lookup answers there is neither a link nor a reason to show.
  const pending = paths === undefined && error === null && hostId.trim() !== '';
  const reason =
    error !== null
      ? `couldn't look up skill: ${error}`
      : target && 'reason' in target
        ? target.reason
        : null;
  const link = target && 'path' in target && error === null ? target : null;
  return (
    <ToolBox
      testID="tool-call"
      state={result?.toolIsError ? 'failed' : 'done'}
      summary={summary}
      source="Skills"
      time={boxTime(entry.startedAt ?? entry.at)}
    >
      {link ? (
        <Pressable
          testID="tool-call-skill-link"
          onPress={() => router.push(editRoute(link.hostId, link.path))}
          accessibilityLabel={`Open skill ${skill}`}
          style={{ flexDirection: 'row', alignItems: 'center' }}
        >
          <ExternalLink size={13} color={colors.leaf} />
          <Text style={{ ...typography.meta, color: colors.leaf, marginLeft: space.xs }}>
            Open SKILL.md
          </Text>
        </Pressable>
      ) : null}
      {!pending && reason ? (
        <Text
          testID="tool-call-skill-unavailable"
          style={{ ...typography.meta, color: colors.ink3 }}
        >
          {reason}
        </Text>
      ) : null}
    </ToolBox>
  );
}
