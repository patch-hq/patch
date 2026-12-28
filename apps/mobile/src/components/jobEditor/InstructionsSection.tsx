// "Instructions": the skill to run, and the prompt it gets. A script has neither: it has no chat to
// hand a first turn to.

import React from 'react';
import { Pressable, Text } from 'react-native';
import { resolveSkillEditTarget, withAction } from '@patch/client';
import { useOpenFile } from '../../lib/workspace';
import { fonts, space, textMin, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import { Field, Heading } from './fields';
import { useForm } from './formContext';
import { PromptEditor } from './PromptEditor';

function SkillEdit(): React.ReactElement | null {
  const colors = useTheme();
  const openFile = useOpenFile();
  const { draft, lookups } = useForm();
  const { action } = draft;
  const skill = action.type === 'script' ? '' : (action.skill ?? '');
  const target = resolveSkillEditTarget({
    skill,
    paths: lookups.skills.paths,
    hostId: lookups.skillScope.hostId,
  });
  if (target === null) return null;
  if ('reason' in target) {
    return (
      <Text
        testID="job-skill-edit-unavailable"
        style={{ color: colors.ink3, fontSize: textMin, marginTop: space.xs }}
      >
        {target.reason}
      </Text>
    );
  }
  return (
    <Pressable onPress={() => openFile(target.hostId, target.path)} style={{ marginTop: space.xs }}>
      <Text
        testID="job-skill-edit"
        style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyBold }}
      >
        Edit
      </Text>
    </Pressable>
  );
}

export function InstructionsSection(): React.ReactElement | null {
  const { draft, update, lookups } = useForm();
  const { action } = draft;
  if (action.type === 'script') return null;
  const skill = action.skill ?? '';
  const options = Array.from(new Set([...(skill ? [skill] : []), ...lookups.skills.skills]));
  return (
    <>
      <Heading>Instructions</Heading>
      <Field label="Skill">
        <OptionPicker
          block
          testID="job-skill"
          selectedId={skill}
          selectedLabel={skill === '' ? 'None' : skill}
          emptyText="No skills in this folder."
          disabled={lookups.skillScope.folder.trim() === ''}
          options={[{ id: '', label: 'None' }, ...options.map((s) => ({ id: s, label: s }))]}
          onSelect={(v) => update((d) => withAction(d, { skill: v || undefined }))}
        />
        {options.length > 0 ? <SkillEdit /> : null}
      </Field>
      <PromptEditor />
    </>
  );
}
