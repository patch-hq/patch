// Drafts (spec/14 § New chat drafts, spec/15 § New chat flow): every new chat not yet
// sent, in one card. Tapping a row continues it; × discards it everywhere.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter, type Href } from 'expo-router';
import { FileText, X } from 'lucide-react-native';
import { folderName } from '@patch/wire';
import { cardPos } from '../../lib/chatList';
import { space, typography, useTheme } from '../../lib/theme';
import {
  hasDraftText,
  useNewChatDraftStore,
  type NewChatDraft,
} from '../../stores/newChatDraftStore';
import { CardRow } from './Card';
import { ProjectHeader } from './ProjectCard';

/** The drafts that have text, in the order the store keeps them. */
export function useDrafts(): NewChatDraft[] {
  const drafts = useNewChatDraftStore((s) => s.drafts);
  const order = useNewChatDraftStore((s) => s.order);
  return React.useMemo(
    () =>
      order.map((id) => drafts[id]).filter((d): d is NewChatDraft => !!d && hasDraftText(d.text)),
    [drafts, order],
  );
}

function DraftRow({
  draft,
  pos,
  n,
}: {
  draft: NewChatDraft;
  pos: number;
  n: number;
}): React.ReactElement {
  const colors = useTheme();
  const router = useRouter();
  return (
    <CardRow
      pos={cardPos(pos, n)}
      testID={`draft-row-${draft.id}`}
      onPress={() => router.push(`/new-chat?draftId=${encodeURIComponent(draft.id)}` as Href)}
    >
      <FileText size={18} color={colors.ink3} />
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ ...typography.rowTitle, color: colors.ink }}>
          {draft.text.trim()}
        </Text>
        {draft.failure ? (
          <Text
            testID={`draft-failed-${draft.id}`}
            numberOfLines={1}
            style={{ ...typography.meta, color: colors.red, marginTop: 2 }}
          >
            Failed · {draft.failure.sentence}
          </Text>
        ) : draft.folder ? (
          <Text numberOfLines={1} style={{ ...typography.meta, color: colors.ink3, marginTop: 2 }}>
            {folderName(draft.folder)}
          </Text>
        ) : null}
      </View>
      <Pressable
        testID={`draft-discard-${draft.id}`}
        onPress={() => useNewChatDraftStore.getState().remove(draft.id)}
        accessibilityRole="button"
        accessibilityLabel="Discard draft"
        hitSlop={8}
        style={{ padding: space.xs }}
      >
        <X size={18} color={colors.ink3} />
      </Pressable>
    </CardRow>
  );
}

/** Whether any draft has text, without following every keystroke of one. */
export function useHasDrafts(): boolean {
  return useNewChatDraftStore((s) => Object.values(s.drafts).some((d) => hasDraftText(d.text)));
}

export function DraftsSection(): React.ReactElement {
  const drafts = useDrafts();
  return (
    <View testID="drafts-section">
      <ProjectHeader label="Drafts" />
      {drafts.map((d, i) => (
        <DraftRow key={d.id} draft={d} pos={i} n={drafts.length} />
      ))}
    </View>
  );
}
