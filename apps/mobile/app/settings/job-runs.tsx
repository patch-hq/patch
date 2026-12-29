// A job and its runs (design runs.html): the switch, Run now and Edit, the job in three facts, and
// every run with what it said. A skipped run gives its reason, a broken check its full reason.

import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import {
  draftFromJob,
  nextRun,
  submitChange,
  usePreference,
  wallOf,
  whenWords,
  zoneOrUtc,
  type FormContext,
} from '@patch/client';
import { JobListEntry, type Job } from '@patch/wire/jobs';
import { folderName } from '@patch/wire';
import { api } from '../../src/api/rest';
import { NotLoaded } from '../../src/components/NotLoaded';
import { RunRow, type RunRowData } from '../../src/components/jobRuns/RunRow';
import { inform } from '../../src/lib/dialogs';
import { useGoBack } from '../../src/lib/goBack';
import { triggerLabel } from '../../src/lib/jobDescribe';
import { useRaisedStatusBar } from '../../src/lib/statusBarTone';
import { useJobs } from '../../src/lib/useJobs';
import { useRosterRows } from '../../src/stores/rosterIndex';
import { radii, space, typography, useTheme } from '../../src/lib/theme';
import { ToggleSwitch } from '../../src/components/settings/ui';

const RUNS_SHOWN = 100;

/** "13:05", with the day in front when it was not today. */
function timeWords(ts: number, now: number, zone: string): string {
  const at = wallOf(ts, zone);
  return at.day === wallOf(now, zone).day
    ? at.time
    : `${at.day.slice(8)}/${at.day.slice(5, 7)} ${at.time}`;
}

function OutlineButton({
  label,
  onPress,
  testID,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  testID: string;
  busy?: boolean;
}): React.ReactElement {
  const colors = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      style={{
        paddingVertical: space.sm + 2,
        paddingHorizontal: space.lg,
        borderRadius: radii.radius,
        borderWidth: 1,
        borderColor: colors.divider,
        backgroundColor: colors.paperRaised,
        opacity: busy ? 0.6 : 1,
      }}
    >
      <Text style={{ ...typography.body, color: colors.ink }}>{label}</Text>
    </Pressable>
  );
}

function Fact({ label, value }: { label: string; value: string }): React.ReactElement {
  const colors = useTheme();
  return (
    <View style={{ flexShrink: 1 }}>
      <Text style={{ ...typography.meta, color: colors.ink3 }}>{label}</Text>
      <Text style={{ ...typography.body, color: colors.ink, marginTop: 2 }}>{value}</Text>
    </View>
  );
}

export default function JobRuns(): React.ReactElement {
  const router = useRouter();
  const goBack = useGoBack('/(tabs)/jobs');
  const colors = useTheme();
  useRaisedStatusBar();
  const id = useLocalSearchParams<{ id?: string }>().id ?? '';
  const zone = usePreference((p) => p.timezone ?? '');
  const { jobs, view, error, retry } = useJobs();
  const chats = useRosterRows();
  const found = (jobs as Job[] | undefined)?.find((j) => j.id === id);

  const [runs, setRuns] = React.useState<RunRowData[] | null>(null);
  const [failure, setFailure] = React.useState<string | null>(null);
  const [hideSkipped, setHideSkipped] = React.useState(false);
  const [running, setRunning] = React.useState(false);

  const load = React.useCallback(async (): Promise<void> => {
    try {
      setRuns((await api.jobRuns(id, RUNS_SHOWN)).runs);
      setFailure(null);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    }
  }, [id]);
  // The runs are re-read while the page is in front: every few seconds, and every second for a
  // little while after Run now, so the new run shows up without leaving.
  const burstUntil = React.useRef(0);
  useFocusEffect(
    React.useCallback(() => {
      void load();
      let tick = 0;
      const t = setInterval(() => {
        tick += 1;
        if (Date.now() < burstUntil.current || tick % 4 === 0) void load();
      }, 1000);
      return () => clearInterval(t);
    }, [load]),
  );

  const runNow = async (): Promise<void> => {
    setRunning(true);
    try {
      await api.runJob(id);
      burstUntil.current = Date.now() + 15_000;
      await load();
    } catch (e) {
      // The server's own words: a run that was refused says why.
      inform('Run now failed', e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const now = Date.now();
  const ctx: FormContext = { zone, now };
  const draft = found ? draftFromJob(JobListEntry.parse(found)) : null;
  const next = draft ? nextRun(draft, ctx) : null;
  const skipped = (runs ?? []).filter((r) => r.status === 'gate-held').length;
  const shown = (runs ?? []).filter((r) => !(hideSkipped && r.status === 'gate-held'));
  const action = found?.action;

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
        <Pressable onPress={goBack} style={{ padding: space.sm }} accessibilityLabel="Back">
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <Text
          numberOfLines={1}
          style={{ ...typography.title, color: colors.ink, marginLeft: space.sm, flex: 1 }}
        >
          {found?.name ?? ''}
        </Text>
        {found ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
            <ToggleSwitch
              label="Enabled"
              testID="job-runs-enabled"
              value={found.enabled}
              onChange={(on) => void submitChange('job.patch', { id, body: { enabled: on } })}
            />
            <Text style={{ ...typography.meta, color: colors.ink2 }}>
              {found.enabled ? 'On' : 'Off'}
            </Text>
          </View>
        ) : null}
      </View>
      {!found ? (
        <NotLoaded
          view={view}
          error={view === 'failed' ? error : null}
          onRetry={() => void retry()}
        />
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxxl }}>
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <OutlineButton
              label="Run now"
              testID="job-run-now"
              busy={running}
              onPress={() => void runNow()}
            />
            <OutlineButton
              label="Edit"
              testID="job-edit"
              onPress={() => router.push(`/settings/job-editor?id=${id}` as `/settings/job-editor`)}
            />
          </View>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              columnGap: space.xl,
              rowGap: space.md,
              marginVertical: space.lg,
            }}
          >
            <Fact label="Schedule" value={triggerLabel(found.trigger)} />
            {next !== null ? (
              <Fact label="Next run" value={whenWords(next, now, zoneOrUtc(zone))} />
            ) : null}
            {action && action.type !== 'message' && action.folder !== '' ? (
              <Fact label="Folder" value={folderName(action.folder)} />
            ) : null}
          </View>
          <View
            style={{
              borderWidth: 1,
              borderColor: colors.lineSoft,
              borderRadius: radii.radius,
              backgroundColor: colors.paperRaised,
              overflow: 'hidden',
            }}
          >
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: space.lg,
              }}
            >
              <Text style={{ ...typography.title, color: colors.ink }}>Runs</Text>
              {skipped > 0 ? (
                <Pressable
                  testID="runs-hide-skipped"
                  onPress={() => setHideSkipped((v) => !v)}
                  style={{
                    paddingVertical: space.xs + 2,
                    paddingHorizontal: space.md,
                    borderRadius: radii.pill,
                    borderWidth: 1,
                    borderColor: colors.divider,
                  }}
                >
                  <Text style={{ ...typography.meta, color: colors.ink }}>
                    {hideSkipped ? `Show ${skipped} skipped` : `Hide ${skipped} skipped`}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            {failure !== null ? (
              <Text
                testID="runs-failure"
                style={{ ...typography.meta, color: colors.red, padding: space.lg }}
              >
                {failure}
              </Text>
            ) : null}
            {runs !== null && shown.length === 0 && failure === null ? (
              <Text style={{ ...typography.meta, color: colors.ink3, padding: space.lg }}>
                No runs yet
              </Text>
            ) : null}
            {shown.map((r, i) => (
              <RunRow
                key={`${r.ts}-${i}`}
                run={r}
                time={timeWords(r.ts, now, zoneOrUtc(zone))}
                title={r.action?.chatId ? (chats[r.action.chatId]?.name ?? null) : null}
                onOpenChat={(chatId) => router.push(`/chats/${chatId}`)}
              />
            ))}
          </View>
        </ScrollView>
      )}
    </View>
  );
}
