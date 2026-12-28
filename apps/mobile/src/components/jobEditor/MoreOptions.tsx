// "More options": what a job rarely needs. Closed, its heading lists what is set. A one-off has only
// the chat settings and the group; a repeating job also has its active time and what to do when a
// run is still going.

import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ChevronDown, ChevronRight } from 'lucide-react-native';
import { NEW_GROUP, buildGroupOptions, permissionModeLabel, withAction } from '@patch/client';
import { resolvePermissionModeForModel, type PermissionMode } from '@patch/wire';
import { PERMISSION_MODE_ORDER, offeredPermissionModes } from '../../lib/permissionModes';
import { moreSummary } from '../../lib/jobForm';
import { space, typography, useTheme } from '../../lib/theme';
import { OptionPicker } from '../OptionPicker';
import { ActiveTimeFields } from './ActiveTimeFields';
import { Field, Group, Input, SwitchRow } from './fields';
import { useForm } from './formContext';
import { RunsFields } from './RunsFields';

function PermissionField(): React.ReactElement | null {
  const { draft, update } = useForm();
  const { action } = draft;
  if (action.type !== 'spawn') return null;
  const model = action.model ?? '';
  const mode = action.permissionMode ?? 'auto';
  const shown = model === '' ? mode : resolvePermissionModeForModel(mode, model).mode;
  return (
    <Field label="Permissions">
      <OptionPicker
        block
        testID="job-spawn-permission-mode"
        selectedId={shown}
        selectedLabel={permissionModeLabel(shown)}
        emptyText="No modes."
        options={PERMISSION_MODE_ORDER.filter(
          (m) => model === '' || offeredPermissionModes(model).includes(m),
        ).map((m) => ({ id: m, label: permissionModeLabel(m) }))}
        onSelect={(v) =>
          update((d) =>
            withAction(d, { permissionMode: v === 'auto' ? undefined : (v as PermissionMode) }),
          )
        }
      />
    </Field>
  );
}

function ChatOptions(): React.ReactElement | null {
  const { draft, update } = useForm();
  const { action, trigger } = draft;
  if (action.type === 'script') return null;
  const set = (fields: Record<string, unknown>): void => update((d) => withAction(d, fields));
  const hasRequest = trigger.type === 'webhook' || trigger.type === 'follows';
  const hasChat = action.type !== 'message';
  if (!hasRequest && !hasChat) return null;
  return (
    <>
      <Group>Chat</Group>
      <PermissionField />
      {hasRequest ? (
        <SwitchRow
          label="Include request"
          value={action.includePayload !== false}
          onChange={(v) => set({ includePayload: v ? undefined : false })}
          testID="job-include-payload"
        />
      ) : null}
      {hasChat ? (
        <>
          <SwitchRow
            label="Notify at end"
            value={action.notifyOnComplete !== false}
            onChange={(v) => set({ notifyOnComplete: v ? undefined : false })}
            testID="job-spawn-notify-on-complete"
          />
          <SwitchRow
            label="Hide chat"
            value={action.startHidden === true}
            onChange={(v) => set({ startHidden: v ? true : undefined })}
            testID="job-spawn-hidden"
          />
        </>
      ) : null}
    </>
  );
}

function Organise(): React.ReactElement {
  const { draft, update, lookups } = useForm();
  const groups = buildGroupOptions(lookups.jobs);
  const [custom, setCustom] = React.useState(false);
  // A stored group that is not one of the options is ad hoc: the select drops into free text.
  const adHoc = custom || (draft.group !== '' && !groups.includes(draft.group));
  const set = (fields: Partial<typeof draft>): void => update((d) => ({ ...d, ...fields }));
  return (
    <>
      <Group>Organise</Group>
      <Field label="Group" field="group">
        <OptionPicker
          block
          testID="job-group"
          selectedId={adHoc ? NEW_GROUP : draft.group}
          selectedLabel={adHoc ? 'New group…' : draft.group || 'Ungrouped'}
          emptyText="No groups yet."
          options={[
            { id: '', label: 'Ungrouped' },
            ...groups.map((g) => ({ id: g, label: g })),
            { id: NEW_GROUP, label: 'New group…' },
          ]}
          onSelect={(id) => {
            setCustom(id === NEW_GROUP);
            set({ group: id === NEW_GROUP ? '' : id });
          }}
        />
        {adHoc ? (
          <Input
            value={draft.group}
            onChangeText={(v) => set({ group: v })}
            placeholder="Group name"
            testID="job-group-custom"
            style={{ marginTop: space.sm }}
          />
        ) : null}
      </Field>
      <SwitchRow
        label="Enabled"
        value={draft.enabled}
        onChange={(v) => set({ enabled: v })}
        testID="job-enabled"
      />
    </>
  );
}

export function MoreOptions(): React.ReactElement {
  const colors = useTheme();
  const { draft, moreOpen, setMoreOpen } = useForm();
  const Chevron = moreOpen ? ChevronDown : ChevronRight;
  return (
    <View
      style={{
        marginTop: space.xl,
        borderTopWidth: 1,
        borderColor: colors.lineSoft,
        paddingTop: space.md,
      }}
    >
      <Pressable
        testID="job-more"
        accessibilityRole="button"
        accessibilityState={{ expanded: moreOpen }}
        onPress={() => setMoreOpen(!moreOpen)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: space.sm,
          paddingVertical: space.sm,
        }}
      >
        <Chevron size={18} color={colors.ink2} />
        <Text style={{ ...typography.title, color: colors.ink }}>More options</Text>
        {!moreOpen ? (
          <Text
            testID="job-more-summary"
            numberOfLines={2}
            style={{ ...typography.meta, color: colors.ink3, flex: 1, textAlign: 'right' }}
          >
            {moreSummary(draft)}
          </Text>
        ) : null}
      </Pressable>
      {moreOpen ? (
        <View>
          {draft.oneOff ? null : <ActiveTimeFields />}
          {draft.oneOff ? null : <RunsFields />}
          <ChatOptions />
          <Organise />
        </View>
      ) : null}
    </View>
  );
}
