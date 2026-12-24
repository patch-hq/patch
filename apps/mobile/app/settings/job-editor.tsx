// The mobile job editor (spec/15 § Job editor): the same JobDraft, validation
// and save as web, in phone widgets. This file is the frame (header, back,
// save, run, delete); the fields live in src/components/jobEditor.

import React from 'react';
import { BackHandler, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Trash2 } from 'lucide-react-native';
import { buildGroupOptions } from '@patch/client';
import { api } from '../../src/api/rest';
import { useRosterRows } from '../../src/stores/rosterIndex';
import { NotLoaded } from '../../src/components/NotLoaded';
import { useJobEditor } from '../../src/lib/useJobEditor';
import { useJobLookups } from '../../src/lib/useJobLookups';
import { useRaisedStatusBar } from '../../src/lib/statusBarTone';
import { useGoBack } from '../../src/lib/goBack';
import { fonts, radii, space, typography, useTheme } from '../../src/lib/theme';
import { ActionBody } from '../../src/components/jobEditor/ActionBody';
import { ActionTarget } from '../../src/components/jobEditor/ActionTarget';
import { GateFields } from '../../src/components/jobEditor/GateFields';
import { IdentityFields } from '../../src/components/jobEditor/IdentityFields';
import { SectionTitle } from '../../src/components/jobEditor/fields';
import { TriggerFields } from '../../src/components/jobEditor/TriggerFields';
import { OutsideAccessRow } from '../../src/components/webhooks/OutsideAccessRow';
import { refreshJobs, useJobs } from '../../src/lib/useJobs';
import type { Job } from '@patch/wire/jobs';
import { confirmDestructive, inform, reportFailure } from '../../src/lib/dialogs';

function Button({
  label,
  busy,
  busyLabel,
  onPress,
  testID,
  primary,
}: {
  label: string;
  busy: boolean;
  busyLabel: string;
  onPress: () => void;
  testID: string;
  primary: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      testID={testID}
      style={{
        marginTop: primary ? space.md : space.sm,
        paddingVertical: space.md,
        borderRadius: radii.radius,
        backgroundColor: primary ? colors.leaf : undefined,
        borderWidth: primary ? 0 : 1,
        borderColor: colors.leaf,
        alignItems: 'center',
        opacity: busy ? 0.6 : 1,
      }}
    >
      <Text style={{ color: primary ? colors.onAccent : colors.leaf, fontFamily: fonts.bodyBold }}>
        {busy ? busyLabel : label}
      </Text>
    </Pressable>
  );
}

export default function JobEditor(): React.ReactElement {
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/jobs');
  const colors = useTheme();
  // The status-bar strip matches this screen's white top bar (spec/15 § Safe area).
  useRaisedStatusBar();
  const id = useLocalSearchParams<{ id?: string }>().id;
  const isNew = !id || id === 'new';

  const editor = useJobEditor(id);
  const { draft, update, loading, dirty, where } = editor;
  const chats = useRosterRows();
  const { action } = draft;
  // Skills come from the action's folder, or the recipient chat's.
  const recipient = action.type === 'message' ? chats[action.chatId] : undefined;
  const skillScope =
    action.type === 'message'
      ? { hostId: recipient?.hostId ?? '', folder: recipient?.folder ?? '' }
      : { hostId: action.hostId, folder: action.folder };
  const spawns = action.type === 'spawn' || action.type === 'continue';
  const lookups = useJobLookups(
    skillScope,
    spawns && action.hostId.trim() !== '' ? action.hostId.trim() : null,
  );

  const [saving, setSaving] = React.useState(false);
  const [running, setRunning] = React.useState(false);

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      if (await editor.save(lookups.jobs)) router.back();
    } finally {
      setSaving(false);
    }
  };

  const runNow = async (): Promise<void> => {
    setRunning(true);
    try {
      const result = await api.runJob(draft.base?.id ?? '');
      inform('Run now', `Status: ${result.status}`);
    } catch (e) {
      reportFailure('run', e);
    } finally {
      setRunning(false);
    }
  };

  // Back — the header's and the system's — asks before dropping edits.
  const leave = React.useCallback((): boolean => {
    if (!dirty) {
      goBack();
      return true;
    }
    confirmDestructive({
      title: 'Discard changes?',
      message: 'Your edits to this job have not been saved.',
      cancel: 'Keep editing',
      action: 'Discard',
      onConfirm: goBack,
    });
    return true;
  }, [dirty, goBack]);

  React.useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', leave);
    return () => sub.remove();
  }, [leave]);

  const remove = (): void => {
    confirmDestructive({
      title: 'Delete this job?',
      message: 'This cannot be undone.',
      action: 'Delete',
      onConfirm: () => {
        void api
          .deleteJob(draft.base?.id ?? '')
          .then(() => router.back())
          .catch((e: Error) => reportFailure('delete', e));
      },
    });
  };

  const flag = (text: string, color: string, testID: string): React.ReactElement => (
    <Text style={{ ...typography.meta, color, marginRight: space.sm }} testID={testID}>
      {text}
    </Text>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.paper }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingTop: space.sm,
          paddingHorizontal: space.md,
          paddingBottom: space.sm,
          backgroundColor: colors.paperRaised,
          borderBottomWidth: 1,
          borderColor: colors.lineSoft,
        }}
      >
        <Pressable onPress={leave} style={{ padding: space.sm }} accessibilityLabel="Back">
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Text style={{ ...typography.title, color: colors.ink, marginLeft: space.sm, flex: 1 }}>
          {isNew ? 'New job' : 'Edit job'}
        </Text>
        {/* The job's end condition (spec/08 § One-off jobs), read-only. */}
        {draft.base?.oneOff ? flag('ONE-OFF', colors.waiting, 'job-editor-oneoff') : null}
        {draft.base?.expiredAt !== undefined
          ? flag('EXPIRED', colors.red, 'job-editor-expired')
          : null}
        {!isNew ? (
          <Pressable onPress={remove} style={{ padding: space.sm }} accessibilityLabel="Delete">
            <Trash2 size={20} color={colors.red} />
          </Pressable>
        ) : null}
      </View>

      {loading ? (
        <NotLoaded
          view={editor.view}
          error={editor.view === 'failed' ? editor.error : null}
          onRetry={() => void editor.retry()}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxxl }}>
          <IdentityFields draft={draft} update={update} groups={buildGroupOptions(lookups.jobs)} />
          <TriggerFields draft={draft} update={update} choices={{ addresses: lookups.addresses }} />
          {draft.base ? <JobOutsideAccess jobId={draft.base.id} /> : null}
          <GateFields draft={draft} update={update} />
          <SectionTitle spaced>Action</SectionTitle>
          <ActionTarget draft={draft} update={update} place={where} models={lookups.models} />
          <ActionBody
            draft={draft}
            update={update}
            place={where}
            skills={lookups.skills}
            skillScope={skillScope}
          />
          <Button
            primary
            label={isNew ? 'Create' : 'Save'}
            busy={saving}
            busyLabel="Saving…"
            onPress={() => void save()}
            testID="job-save"
          />
          {!isNew ? (
            <Button
              primary={false}
              label="Run now"
              busy={running}
              busyLabel="Running…"
              onPress={() => void runNow()}
              testID="job-run-now"
            />
          ) : null}
        </ScrollView>
      )}
    </View>
  );
}

/** Shown from the saved job: it is changed at once, apart from the draft. */
function JobOutsideAccess({ jobId }: { jobId: string }): React.ReactElement | null {
  const { jobs } = useJobs();
  const job = (jobs as Job[] | undefined)?.find((j) => j.id === jobId);
  if (!job || job.trigger.type !== 'webhook' || job.action.type === 'script') return null;
  return <OutsideAccessRow id={job.id} access={job.outsideAccess} changed={refreshJobs} />;
}
