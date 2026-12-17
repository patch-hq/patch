// Settings → Report a problem (spec/21 § Report a problem), the phone's half of
// web's page: describe, tick what to include, preview each item, then open a
// pre-filled GitHub issue the reporter files themselves. The chosen logs are
// saved as one zip where the reporter points Android's folder picker, to pick
// with GitHub's add-files button. Nothing leaves the account until then.

import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Linking, Modal, Platform, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { randomUUID } from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import {
  REPORT_DEFAULT_WINDOW_HOURS,
  REPORT_WINDOW_HOURS,
  issueBody,
  newIssueUrl,
  reportZip,
  sourceTitle,
  versionsMarkdown,
  zipName,
  type ProblemReportInfo,
  type ProblemReportLog,
  type ReportSource,
} from '@patch/wire/problem-report';
import { api } from '../../api/rest';
import { space, typography, useTheme } from '../../lib/theme';
import { SettingsSection } from '../SettingsSection';
import { Row } from '../ui/Row';
import { SettingsPage } from './SettingsPage';
import {
  ButtonRow,
  Chips,
  ErrorLine,
  Field,
  FieldLabel,
  Muted,
  SettingsButton,
  ToggleSwitch,
} from './ui';

type Hours = `${(typeof REPORT_WINDOW_HOURS)[number]}`;
const HOUR_OPTIONS = REPORT_WINDOW_HOURS.map((h) => `${h}` as Hours);

type Collected =
  | { state: 'collecting' }
  | { state: 'ready'; log: ProblemReportLog }
  | { state: 'failed'; message: string };

interface Opened {
  url: string;
  zip: string | null;
  onClipboard: boolean;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function lineCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Bytes as base64, for expo-file-system: chunked so a few MB never builds one huge argument list. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Save the zip where the reporter points the folder picker; null when they cancel. */
async function saveZip(name: string, bytes: Uint8Array): Promise<string | null> {
  const saf = FileSystem.StorageAccessFramework;
  const grant = await saf.requestDirectoryPermissionsAsync();
  if (!grant.granted) return null;
  const uri = await saf.createFileAsync(
    grant.directoryUri,
    name.replace(/\.zip$/, ''),
    'application/zip',
  );
  await FileSystem.writeAsStringAsync(uri, toBase64(bytes), {
    encoding: FileSystem.EncodingType.Base64,
  });
  return uri;
}

function newSalt(): string {
  return randomUUID().replace(/-/g, '');
}

export function ReportProblemPage(): React.ReactElement {
  const colors = useTheme();
  const [info, setInfo] = useState<ProblemReportInfo | null>(null);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [withVersions, setWithVersions] = useState(true);
  const [hours, setHours] = useState<Hours>(`${REPORT_DEFAULT_WINDOW_HOURS}` as Hours);
  const [salt, setSalt] = useState(newSalt);
  const [ticked, setTicked] = useState<string[]>([]);
  const [collected, setCollected] = useState<Record<string, Collected>>({});
  const [preview, setPreview] = useState<'versions' | string | null>(null);
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);

  const load = useCallback(() => {
    api
      .problemReport()
      .then((i) => {
        setInfo(i);
        setInfoError(null);
      })
      .catch((e: unknown) => setInfoError(message(e)));
  }, []);
  useEffect(load, [load]);

  const release = (Platform as { constants?: { Release?: string } }).constants?.Release;
  const reporter = {
    label: info?.reporter ?? 'Android phone',
    os: `Android ${release ?? String(Platform.Version)}`,
  };
  const versionsText = info ? versionsMarkdown(info.versions, reporter) : '';

  function collect(source: string, h: Hours): void {
    setCollected((c) => ({ ...c, [source]: { state: 'collecting' } }));
    api
      .problemReportLog({ source, hours: Number(h), salt })
      .then((log) => setCollected((c) => ({ ...c, [source]: { state: 'ready', log } })))
      .catch((e: unknown) => {
        setCollected((c) => ({ ...c, [source]: { state: 'failed', message: message(e) } }));
        setTicked((t) => t.filter((id) => id !== source));
      });
  }

  function tick(source: ReportSource, on: boolean): void {
    if (on) {
      setTicked((t) => [...t, source.id]);
      collect(source.id, hours);
    } else {
      setTicked((t) => t.filter((id) => id !== source.id));
    }
  }

  function changeHours(next: Hours): void {
    setHours(next);
    for (const id of ticked) collect(id, next);
  }

  const chosenLogs = ticked
    .map((id) => collected[id])
    .filter((c): c is Extract<Collected, { state: 'ready' }> => c?.state === 'ready')
    .map((c) => c.log);
  const stillCollecting = ticked.some((id) => collected[id]?.state !== 'ready');
  const canOpen = info !== null && title.trim() !== '' && !stillCollecting && !opening;

  async function open(): Promise<void> {
    if (!info) return;
    setOpening(true);
    setProblem(null);
    try {
      const name = zipName(new Date());
      let zip: string | null = null;
      if (chosenLogs.length > 0) {
        const saved = await saveZip(name, reportZip(chosenLogs));
        if (saved === null) return;
        zip = name;
      }
      const body = issueBody({
        description,
        versions: withVersions ? versionsText : null,
        logs: zip ? { files: chosenLogs.map((l) => l.file), zip, hours: Number(hours) } : null,
      });
      const link = newIssueUrl(info.repo, title.trim(), body);
      if (!link.inLink) await Clipboard.setStringAsync(body);
      await Linking.openURL(link.url);
      setOpened({ url: link.url, zip, onClipboard: !link.inLink });
    } catch (e) {
      setProblem(message(e));
    } finally {
      setOpening(false);
    }
  }

  function reset(): void {
    setTitle('');
    setDescription('');
    setWithVersions(true);
    setTicked([]);
    setCollected({});
    setSalt(newSalt());
    setOpened(null);
    load();
  }

  function previewLink(id: string, testID: string): React.ReactElement {
    return (
      <Text
        testID={testID}
        accessibilityRole="button"
        onPress={() => setPreview(id)}
        style={{ textDecorationLine: 'underline', color: colors.ink }}
      >
        Preview
      </Text>
    );
  }

  function sourceSub(s: ReportSource): React.ReactNode {
    if (s.unavailable) return s.unavailable;
    const c = collected[s.id];
    if (!ticked.includes(s.id)) return c?.state === 'failed' ? c.message : undefined;
    if (!c || c.state === 'collecting') return 'Collecting…';
    if (c.state === 'failed') return c.message;
    return (
      <Text>
        {lineCount(c.log.lines)} · {formatBytes(c.log.bytes)}
        {c.log.trimmed ? ' (newest only)' : ''} · {previewLink(s.id, `report-preview-${s.file}`)}
      </Text>
    );
  }

  const describe = (
    <SettingsSection testID="report-describe">
      <View style={{ padding: space.md }}>
        <FieldLabel>Title</FieldLabel>
        <Field
          testID="report-title"
          value={title}
          editable={opened === null}
          autoCapitalize="sentences"
          onChangeText={setTitle}
        />
        <FieldLabel>What happened</FieldLabel>
        <Field
          testID="report-description"
          value={description}
          editable={opened === null}
          autoCapitalize="sentences"
          autoCorrect
          multiline
          onChangeText={setDescription}
          style={{ minHeight: 110, textAlignVertical: 'top' }}
        />
      </View>
    </SettingsSection>
  );

  if (opened) {
    return (
      <SettingsPage title="Report a problem" testID="settings-page-report">
        {describe}
        <SettingsSection title="Finish on GitHub" testID="report-opened">
          <Row
            title="The issue is open in your browser"
            subtitle={[
              opened.onClipboard
                ? 'The report is on your clipboard: paste it into the issue.'
                : null,
              opened.zip
                ? `${opened.zip} is saved where you chose. On the issue, tap “Paste, drop, or click to add files” and pick it.`
                : 'Submit it there.',
            ]
              .filter(Boolean)
              .join(' ')}
          />
          <View style={{ paddingHorizontal: space.md, paddingBottom: space.md }}>
            <ButtonRow>
              <SettingsButton
                label="Open the issue again"
                variant="quiet"
                testID="report-open-again"
                onPress={() => void Linking.openURL(opened.url)}
              />
              <SettingsButton label="Done" variant="quiet" testID="report-done" onPress={reset} />
            </ButtonRow>
          </View>
        </SettingsSection>
      </SettingsPage>
    );
  }

  const previewSource =
    preview && preview !== 'versions' ? info?.sources.find((s) => s.id === preview) : undefined;
  const previewCollected = previewSource ? collected[previewSource.id] : undefined;
  const previewLog = previewCollected?.state === 'ready' ? previewCollected.log : null;

  return (
    <SettingsPage title="Report a problem" testID="settings-page-report">
      {describe}
      {infoError ? (
        <ErrorLine message={infoError} testID="report-info-error" onRetry={load} />
      ) : null}
      {info ? (
        <SettingsSection title="Include" testID="report-include">
          <Row
            title="App and system versions"
            subtitle={
              <Text>Each device · {previewLink('versions', 'report-preview-versions')}</Text>
            }
            right={
              <ToggleSwitch
                label="Include app and system versions"
                value={withVersions}
                onChange={setWithVersions}
                testID="report-tick-versions"
              />
            }
          />
          {!info.developerLogging ? (
            <Row
              testID="report-logging-off"
              title="Developer logging is off"
              subtitle="Phone and desktop logs need it. Turn it on with `patch settings set developer-logging on`, make the problem happen again, then come back."
            />
          ) : null}
          <View style={{ padding: space.md }}>
            <FieldLabel>Logs from the last</FieldLabel>
            <Chips
              options={HOUR_OPTIONS}
              selected={hours}
              onSelect={changeHours}
              testIDPrefix="report-hours"
              labelPrefix="Logs from the last"
              labelOf={(h) => (h === '1' ? '1 hour' : `${h} hours`)}
            />
          </View>
          {info.sources.map((s) => (
            <Row
              key={s.id}
              testID={`report-item-${s.file}`}
              title={`${sourceTitle(s)}${s.current ? ' (this phone)' : ''}`}
              subtitle={sourceSub(s)}
              right={
                <ToggleSwitch
                  label={`Include ${s.label}`}
                  value={ticked.includes(s.id)}
                  disabled={s.unavailable !== undefined}
                  onChange={(on) => tick(s, on)}
                  testID={`report-tick-${s.file}`}
                />
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      <View style={{ paddingHorizontal: space.xs, marginBottom: space.md }}>
        <Muted testID="report-public">
          The issue is public on GitHub. Paths, emails, addresses, keys and ids are removed from the
          logs; check each one with Preview.
        </Muted>
      </View>
      {problem ? <ErrorLine message={problem} testID="report-error" /> : null}
      <SettingsButton
        label={opening ? 'Opening…' : 'Open on GitHub'}
        testID="report-open"
        disabled={!canOpen}
        onPress={() => void open()}
      />
      <Modal
        visible={preview !== null}
        animationType="slide"
        onRequestClose={() => setPreview(null)}
      >
        <View
          testID="report-preview"
          style={{ flex: 1, backgroundColor: colors.paper, padding: space.md }}
        >
          <Text style={{ ...typography.title, color: colors.ink, marginBottom: space.sm }}>
            {preview === 'versions'
              ? 'App and system versions'
              : previewSource
                ? sourceTitle(previewSource)
                : ''}
          </Text>
          <Muted>
            {preview === 'versions'
              ? 'Goes in the issue text.'
              : previewLog
                ? `Exactly what goes in the zip: ${lineCount(previewLog.lines)}, after scrubbing.`
                : ''}
          </Muted>
          <FlatList
            testID="report-preview-text"
            data={(preview === 'versions' ? versionsText : (previewLog?.content ?? '')).split('\n')}
            keyExtractor={(_line, i) => String(i)}
            initialNumToRender={60}
            style={{
              flex: 1,
              marginVertical: space.md,
              borderWidth: 1,
              borderColor: colors.lineSoft,
              borderRadius: 8,
              backgroundColor: colors.bgSoft,
            }}
            contentContainerStyle={{ padding: space.sm }}
            renderItem={({ item }) => (
              <Text selectable style={{ ...typography.code, color: colors.ink2 }}>
                {item}
              </Text>
            )}
          />
          <ButtonRow>
            <SettingsButton
              label="Leave out"
              variant="quiet"
              testID="report-leave-out"
              onPress={() => {
                if (preview === 'versions') setWithVersions(false);
                else setTicked((t) => t.filter((id) => id !== preview));
                setPreview(null);
              }}
            />
            <SettingsButton
              label="Done"
              testID="report-preview-done"
              onPress={() => setPreview(null)}
            />
          </ButtonRow>
        </View>
      </Modal>
    </SettingsPage>
  );
}
