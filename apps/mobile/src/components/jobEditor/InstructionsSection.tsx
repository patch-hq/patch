// "Instructions": the skill to run, and the prompt it gets. A script has neither: it has no chat to
// hand a first turn to.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { resolveSkillEditTarget, usePushWait, withAction } from '@patch/client';
import { errorCopy, STEP_LABEL } from '@patch/wire';
import { useOpenFile } from '../../lib/workspace';
import { fonts, space, textMin, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import { Field, Heading, Problem } from './fields';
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
    paths: lookups.skills.files?.paths,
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

function SkillsProblem(): React.ReactElement | null {
  const colors = useTheme();
  const { error, retrying, retry } = useForm().lookups.skills;
  if (error === null) return null;
  return (
    <View
      testID="job-skill-error"
      style={{ flexDirection: 'row', alignItems: 'baseline', gap: space.md }}
    >
      <Problem>{errorCopy.title('loadSkillsFailed').text}</Problem>
      <Pressable
        testID="job-skill-retry"
        onPress={retry}
        disabled={retrying}
        accessibilityRole="button"
        accessibilityLabel="Retry loading skills"
        hitSlop={space.md}
      >
        <Text
          style={{
            color: colors.ink2,
            fontFamily: fonts.bodyBold,
            fontSize: textMin,
            opacity: retrying ? 0.5 : 1,
          }}
        >
          {retrying ? 'Retrying…' : STEP_LABEL.retry}
        </Text>
      </Pressable>
    </View>
  );
}

function useSkillsNote(): string | undefined {
  const { files, error } = useForm().lookups.skills;
  const loading = usePushWait('Loading skills…');
  if (files !== undefined) return files.names.size === 0 ? 'No skills in this folder' : undefined;
  return error === null ? loading : undefined;
}

export function InstructionsSection(): React.ReactElement | null {
  const { draft, update, lookups } = useForm();
  const note = useSkillsNote();
  const { action } = draft;
  if (action.type === 'script') return null;
  const skill = action.skill ?? '';
  const { hostId, folder } = lookups.skillScope;
  const options = Array.from(
    new Set([...(skill ? [skill] : []), ...(lookups.skills.files?.names ?? [])]),
  );
  return (
    <>
      <Heading>Instructions</Heading>
      <Field label="Skill">
        <OptionPicker
          block
          testID="job-skill"
          selectedId={skill}
          selectedLabel={skill === '' ? 'None' : skill}
          note={note}
          disabled={hostId.trim() === '' || folder.trim() === ''}
          options={[{ id: '', label: 'None' }, ...options.map((s) => ({ id: s, label: s }))]}
          onSelect={(v) => update((d) => withAction(d, { skill: v || undefined }))}
        />
        <SkillsProblem />
        <SkillEdit />
      </Field>
      <PromptEditor />
    </>
  );
}
