import React from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { withAction, withChatMode } from '@patch/client';
import { resolvePermissionModeForModel, type PermissionMode } from '@patch/wire';
import { fileRoute } from '../../lib/filesRoutes';
import { resolveSkillEditTarget } from '../../lib/skillEditTarget';
import {
  PERMISSION_MODE_ORDER,
  offeredPermissionModes,
  permissionModeLabel,
} from '../../lib/permissionModes';
import { fonts, space, textMin, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import {
  Field,
  Hint,
  Input,
  Pills,
  ScriptInput,
  SwitchRow,
  TimeoutInput,
  type SectionProps,
} from './fields';

interface Props extends SectionProps {
  place: { hostId: string; folder: string };
  /** The folder and host the skill list was fetched for, and what that host answered. */
  skills: { skills: string[]; paths: Record<string, string> | undefined };
  skillScope: { hostId: string; folder: string };
}

function SkillEditLink({
  skill,
  paths,
  hostId,
}: {
  skill: string;
  paths: Props['skills']['paths'];
  hostId: string;
}) {
  const colors = useTheme();
  const router = useRouter();
  const target = resolveSkillEditTarget({ skill, paths, hostId });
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
    <Pressable
      onPress={() => router.push(fileRoute(target.hostId, target.path))}
      style={{ marginTop: space.xs }}
    >
      <Text
        testID="job-skill-edit"
        style={{ color: colors.leaf, fontSize: textMin, fontFamily: fonts.bodyBold }}
      >
        Edit
      </Text>
    </Pressable>
  );
}

function ScriptFields({ draft, update }: SectionProps) {
  const { action } = draft;
  if (action.type !== 'script') return null;
  return (
    <>
      {/* The command is handed to `bash -lc` whole, so a whole gate lives in this field rather
          than in a file on the host where no surface can show it. */}
      <Field label="Command · run by `bash -lc` in the folder above">
        <ScriptInput
          value={action.command}
          onChangeText={(v) => update((d) => withAction(d, { command: v }))}
          testID="job-script-command"
        />
      </Field>
      <Field label="Timeout (ms) · empty means 60000">
        <TimeoutInput
          value={action.timeoutMs}
          onChange={(ms) => update((d) => withAction(d, { timeoutMs: ms }))}
          testID="job-script-timeout"
        />
      </Field>
      <Hint style={{ marginBottom: space.md }}>
        Print a verdict on every fire, last line — it becomes the run’s headline. Announce a chat
        you start with `patch:chat &lt;chatId&gt;`. Exit non-zero only for a fault.
      </Hint>
    </>
  );
}

/** Skill and Prompt are the agent's first turn, so a script, which has no chat to deliver one into, has neither. */
function FirstTurn({ draft, update, place, skills, skillScope }: Props) {
  const { action } = draft;
  if (action.type === 'script') return null;
  const spawns = action.type !== 'message';
  const skill = action.skill ?? '';
  const options = Array.from(new Set([...(skill ? [skill] : []), ...skills.skills]));
  const set = (fields: Record<string, unknown>): void => update((d) => withAction(d, fields));
  return (
    <>
      <Hint style={{ marginBottom: space.sm }}>
        Provide a Skill, a Prompt, or both (the Skill runs with the Prompt as its input).
      </Hint>
      <Field label="Skill">
        {skillScope.folder.trim() === '' ? (
          <Hint>{spawns ? 'Pick a folder first.' : 'Pick a recipient chat first.'}</Hint>
        ) : options.length === 0 ? (
          <Hint>No skills in this folder.</Hint>
        ) : (
          <OptionPicker
            testID="job-skill"
            selectedId={skill}
            selectedLabel={skill === '' ? 'none' : skill}
            emptyText="No skills in this folder."
            options={[{ id: '', label: 'none' }, ...options.map((s) => ({ id: s, label: s }))]}
            onSelect={(v) => set({ skill: v || undefined })}
          />
        )}
        {skillScope.folder.trim() !== '' && options.length > 0 ? (
          <SkillEditLink skill={skill} paths={skills.paths} hostId={skillScope.hostId} />
        ) : null}
      </Field>
      <SwitchRow
        label="Send agent trigger payload"
        value={action.includePayload !== false}
        onChange={(v) => set({ includePayload: v ? undefined : false })}
        testID="job-include-payload"
      />
      <Field label="Prompt">
        <Input
          value={action.prompt ?? ''}
          onChangeText={(v) => set({ prompt: v || undefined })}
          multiline
          placeholder="What should the agent do?"
          testID="job-prompt"
          style={{ minHeight: 88, textAlignVertical: 'top' }}
        />
      </Field>
      {action.type !== 'message' ? (
        <>
          <Field label="Deduplication key · optional">
            <Input
              value={action.type === 'continue' ? (action.key ?? '') : ''}
              onChangeText={(v) =>
                update((d) => withChatMode(d, v.trim() !== '' ? 'item' : 'spawn', place, v))
              }
              placeholder="{{payload.event_data.id}}"
              autoCapitalize="none"
              testID="job-ensure-key"
            />
            <Hint style={{ marginTop: space.xs }}>
              Mustache template evaluated against each fire's payload. Each distinct key gets its
              own durable chat, created on first fire and reused after — leave empty for a fresh
              chat every fire.
            </Hint>
          </Field>
          {action.type === 'spawn' ? <PermissionModes draft={draft} update={update} /> : null}
          <SwitchRow
            label="Hide chat from sidebar"
            value={action.startHidden === true}
            onChange={(v) => set({ startHidden: v ? true : undefined })}
            testID="job-spawn-hidden"
          />
          <SwitchRow
            label="Notify when job complete"
            gap={space.md}
            value={action.notifyOnComplete !== false}
            onChange={(v) => set({ notifyOnComplete: v ? undefined : false })}
            testID="job-spawn-notify-on-complete"
          />
        </>
      ) : null}
    </>
  );
}

function PermissionModes({ draft, update }: SectionProps) {
  const { action } = draft;
  if (action.type !== 'spawn') return null;
  const model = action.model ?? '';
  const mode = action.permissionMode ?? 'auto';
  return (
    <Field label="Permission mode">
      <Pills<PermissionMode>
        testID="job-spawn-permission-mode"
        value={model === '' ? mode : resolvePermissionModeForModel(mode, model).mode}
        onChange={(v) =>
          update((d) => withAction(d, { permissionMode: v === 'auto' ? undefined : v }))
        }
        options={PERMISSION_MODE_ORDER.filter(
          (m) => model === '' || offeredPermissionModes(model).includes(m),
        ).map((m) => ({ value: m, label: permissionModeLabel(m) }))}
      />
    </Field>
  );
}

export function ActionBody(props: Props): React.ReactElement {
  return (
    <>
      <ScriptFields draft={props.draft} update={props.update} />
      <FirstTurn {...props} />
    </>
  );
}
