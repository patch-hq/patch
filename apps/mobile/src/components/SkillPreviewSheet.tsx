// The composer skill chip's tap preview (spec/15 § Skill autocomplete): the
// same information web's hover preview shows — full description, the rest of
// the frontmatter, an Edit link — reached by tapping the chip instead of
// hovering it, since a phone has no hover. A bottom sheet, matching every
// other tap-triggered card on this surface (ChatLongPressSheet.tsx).
//
// NO FALLBACK: a skill with no description or no frontmatter shows only what
// it actually has — never an invented description or a "no description"
// filler line (matches packages/web/src/components/SkillPreviewPanel.tsx).

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { space, typography, fonts, useTheme } from '../lib/theme';
import { Sheet } from './ui/Sheet';
import { SheetHeader } from './ui/SheetHeader';
import { editRoute } from '../lib/hostFiles';
import { resolveSkillEditTarget } from '../lib/skillEditTarget';

/** Frontmatter fields already shown elsewhere in the sheet — excluded from
 *  the "rest of the frontmatter" list so nothing repeats. */
const SHOWN_ELSEWHERE = new Set(['name', 'description']);

interface SkillPreviewSheetProps {
  /** `null` closes the sheet. */
  skill: { name: string; description: string | undefined } | null;
  frontmatter: Record<string, Record<string, string>> | undefined;
  paths: Record<string, string> | undefined;
  hostId: string;
  onClose(): void;
}

export function SkillPreviewSheet({
  skill,
  frontmatter,
  paths,
  hostId,
  onClose,
}: SkillPreviewSheetProps): React.ReactElement | null {
  const colors = useTheme();
  const router = useRouter();
  if (!skill) return null;
  const fields = frontmatter?.[skill.name];
  const extraFields = fields
    ? Object.entries(fields).filter(([key]) => !SHOWN_ELSEWHERE.has(key))
    : [];
  const editTarget = resolveSkillEditTarget({ skill: skill.name, paths, hostId });

  return (
    <Sheet testID="skill-preview-sheet" onClose={onClose}>
      <SheetHeader title={`/${skill.name}`} />
      {skill.description ? (
        <Text
          testID="skill-preview-desc"
          style={{ ...typography.secondary, color: colors.ink2, marginTop: space.xs }}
        >
          {skill.description}
        </Text>
      ) : null}
      {extraFields.length > 0 ? (
        <View testID="skill-preview-fields" style={{ marginTop: space.sm, gap: space.xs }}>
          {extraFields.map(([key, value]) => (
            <View key={key} style={{ flexDirection: 'row', gap: space.xs }}>
              <Text
                style={{
                  ...typography.secondary,
                  fontFamily: fonts.bodyBold,
                  color: colors.ink3,
                }}
              >
                {key}
              </Text>
              <Text style={{ ...typography.secondary, color: colors.ink3, flexShrink: 1 }}>
                {value}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {editTarget && 'hostId' in editTarget ? (
        <Pressable
          testID="skill-preview-edit"
          style={{ marginTop: space.sm }}
          onPress={() => {
            onClose();
            router.push(editRoute(editTarget.hostId, editTarget.path));
          }}
        >
          <Text
            style={{
              ...typography.secondary,
              color: colors.leaf,
              fontFamily: fonts.bodyBold,
            }}
          >
            Edit
          </Text>
        </Pressable>
      ) : null}
    </Sheet>
  );
}
