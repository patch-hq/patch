// The mobile job editor (spec/15 § Job editor): the same JobDraft, validation and save as web, in
// phone widgets, laid out as the approved design: When, What, Instructions, then More options.
// This file is the frame (header, back, save, delete, scrolling to a problem); the parts live in
// src/components/jobEditor.

import React from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type HostInstance,
  type ScrollViewInstance,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Trash2 } from 'lucide-react-native';
import { changeNow, type FieldKey } from '@patch/client';
import type { Job } from '@patch/wire/jobs';
import { NotLoaded } from '../../src/components/NotLoaded';
import { InstructionsSection } from '../../src/components/jobEditor/InstructionsSection';
import { MoreOptions } from '../../src/components/jobEditor/MoreOptions';
import { WhatSection } from '../../src/components/jobEditor/WhatSection';
import { WhenSection } from '../../src/components/jobEditor/WhenSection';
import { Field, Problem } from '../../src/components/jobEditor/fields';
import { FormProvider, useGateTest } from '../../src/components/jobEditor/formContext';
import { OutsideAccessRow } from '../../src/components/webhooks/OutsideAccessRow';
import { confirmDestructive } from '../../src/lib/dialogs';
import { useGoBack } from '../../src/lib/goBack';
import { inMoreOptions, orderedProblems } from '../../src/lib/jobForm';
import { useJobEditor } from '../../src/lib/useJobEditor';
import { useJobLookups } from '../../src/lib/useJobLookups';
import { refreshJobs, useJobs } from '../../src/lib/useJobs';
import { useRaisedStatusBar } from '../../src/lib/statusBarTone';
import { useRosterRows } from '../../src/stores/rosterIndex';
import { fonts, radii, space, typography, useTheme } from '../../src/lib/theme';

/** Fields a problem on which is shown at the foot of the form, as they have no field of their own on it. */
const LOOSE: readonly FieldKey[] = ['timeout', 'loop', 'goals', 'form'];

export default function JobEditor(): React.ReactElement {
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/jobs');
  const colors = useTheme();
  // The status-bar strip matches this screen's white top bar (spec/15 § Safe area).
  useRaisedStatusBar();
  const id = useLocalSearchParams<{ id?: string }>().id;
  const isNew = !id || id === 'new';

  const editor = useJobEditor(id);
  const { draft, update, loading, dirty, where, ctx, problems, last } = editor;
  const chats = useRosterRows();
  const { action } = draft;
  // Skills come from the action's folder, or the recipient chat's.
  const recipient = action.type === 'message' ? chats[action.chatId] : undefined;
  const skillScope =
    action.type === 'message'
      ? { hostId: recipient?.hostId ?? '', folder: recipient?.folder ?? '' }
      : { hostId: action.hostId, folder: action.folder };
  const lookups = useJobLookups(skillScope);
  const rawTest = useGateTest(draft);

  const [saving, setSaving] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);

  // Where each field sits, so a failed save can show the first problem.
  const scroll = React.useRef<ScrollViewInstance>(null);
  const content = React.useRef<HostInstance>(null);
  const nodes = React.useRef(new Map<string, HostInstance | null>());
  const place = React.useCallback((key: string, node: unknown): void => {
    nodes.current.set(key, node as HostInstance | null);
  }, []);
  const [reveal, setReveal] = React.useState<{ key: FieldKey; n: number } | null>(null);
  React.useEffect(() => {
    if (reveal === null) return;
    const node = nodes.current.get(reveal.key);
    const parent = content.current;
    if (!node || !parent) return;
    node.measureLayout(parent, (_x, y) => scroll.current?.scrollTo({ y: Math.max(0, y - 24) }));
  }, [reveal]);

  const save = async (): Promise<void> => {
    setSaving(true);
    try {
      if (await editor.save(lookups.jobs)) {
        router.back();
        return;
      }
    } finally {
      setSaving(false);
    }
  };
  // Test check with something missing shows it on the field that lacks it and runs nothing.
  const test = {
    ...rawTest,
    run: (): void => {
      const lacking = editor.tryCheck();
      if (lacking === null) {
        rawTest.run();
        return;
      }
      setTimeout(() => setReveal((r) => ({ key: lacking, n: (r?.n ?? 0) + 1 })), 50);
    },
  };

  // After a refused save the first problem on the page is brought into view, opening More options for one inside it.
  const [tried, setTried] = React.useState(0);
  const first = orderedProblems(problems).find(([k]) => !LOOSE.includes(k))?.[0];
  const shownFor = React.useRef(0);
  React.useEffect(() => {
    // Once per attempt, as soon as there is a problem to show; typing in a field must not move the page.
    if (tried === 0 || tried === shownFor.current || first === undefined) return;
    shownFor.current = tried;
    if (inMoreOptions(first)) setMoreOpen(true);
    // Let the section open before measuring where the field is.
    const t = setTimeout(() => setReveal((r) => ({ key: first, n: (r?.n ?? 0) + 1 })), 50);
    return () => clearTimeout(t);
  }, [tried, first]);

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
        changeNow('job.delete', { id: draft.base?.id ?? '' });
        router.back();
      },
    });
  };

  const loose = orderedProblems(problems).filter(([k]) => LOOSE.includes(k));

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
        {draft.base?.expiredAt !== undefined ? (
          <Text
            style={{ ...typography.meta, color: colors.red, marginRight: space.sm }}
            testID="job-editor-expired"
          >
            EXPIRED
          </Text>
        ) : null}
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
        <FormProvider
          value={{
            draft,
            update,
            ctx,
            problems,
            place,
            lookups: {
              jobs: lookups.jobs,
              addresses: lookups.addresses,
              skills: lookups.skills,
              skillScope,
            },
            where,
            last,
            test,
            moreOpen,
            setMoreOpen,
          }}
        >
          <ScrollView
            ref={scroll}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxxl }}
          >
            <View ref={content} collapsable={false}>
              <Field field="name">
                <TextInput
                  value={draft.name}
                  onChangeText={(v) => update((d) => ({ ...d, name: v }))}
                  placeholder="Name this job"
                  placeholderTextColor={colors.inkFaint}
                  testID="job-name"
                  style={{
                    ...typography.screenTitle,
                    color: colors.ink,
                    padding: 0,
                  }}
                />
              </Field>
              <WhenSection />
              {draft.base ? <JobOutsideAccess jobId={draft.base.id} /> : null}
              <WhatSection />
              <InstructionsSection />
              <MoreOptions />
              {loose.map(([k, text]) => (
                <Problem key={k}>{text}</Problem>
              ))}
              {editor.saveError !== null ? (
                <Text testID="job-save-error" style={{ ...typography.meta, color: colors.red }}>
                  {editor.saveError}
                </Text>
              ) : null}
            </View>
          </ScrollView>
          <View
            style={{
              flexDirection: 'row',
              paddingHorizontal: space.lg,
              paddingVertical: space.md,
              borderTopWidth: 1,
              borderColor: colors.lineSoft,
              backgroundColor: colors.paperRaised,
            }}
          >
            <Pressable
              onPress={() => {
                setTried((n) => n + 1);
                void save();
              }}
              disabled={saving}
              testID="job-save"
              accessibilityRole="button"
              style={{
                paddingVertical: space.md,
                paddingHorizontal: space.xl,
                borderRadius: radii.radius,
                backgroundColor: colors.leaf,
                opacity: saving ? 0.6 : 1,
              }}
            >
              <Text
                style={{ ...typography.body, color: colors.onAccent, fontFamily: fonts.bodyBold }}
              >
                {saving ? 'Saving…' : isNew ? 'Create' : 'Save'}
              </Text>
            </Pressable>
          </View>
        </FormProvider>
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
