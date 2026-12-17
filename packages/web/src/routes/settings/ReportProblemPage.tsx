// Settings → Report a problem (spec/21 § Report a problem), after VS Code's
// Help → Report Issue. The reporter describes the problem, ticks what to
// include and can preview each item; Open on GitHub opens a pre-filled issue
// they file themselves, with the chosen logs saved as one zip to drag in.
// Nothing leaves the account until they open the issue.

import { useEffect, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  REPORT_DEFAULT_WINDOW_HOURS,
  REPORT_WINDOW_HOURS,
  issueBody,
  newIssueUrl,
  reportZip,
  sourceTitle,
  versionsMarkdown,
  zipName,
  type ProblemReportLog,
  type ReportSource,
} from '@patch/wire/problem-report';
import { api } from '../../api/rest.js';
import { ModalOverlay } from '../../components/ModalOverlay.js';
import { getDesktopBridge } from '../../lib/desktopBridge.js';
import { problemText } from './sharedWrite.js';
import { Group, Note, Pills, Row, SettingsPage } from './ui.js';

type Hours = `${(typeof REPORT_WINDOW_HOURS)[number]}`;
const HOUR_OPTIONS = REPORT_WINDOW_HOURS.map((h) => `${h}` as Hours);
const HOUR_LABELS = Object.fromEntries(
  HOUR_OPTIONS.map((h) => [h, h === '1' ? '1 hour' : `${h} hours`]),
) as Record<Hours, string>;

type Collected =
  | { state: 'collecting' }
  | { state: 'ready'; log: ProblemReportLog }
  | { state: 'failed'; message: string };

interface Opened {
  url: string;
  zip: { name: string; path: string | null } | null;
  onClipboard: boolean;
}

/** The OS a browser admits to; the desktop shell says its own exactly. */
function browserOs(): string | null {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad/.test(ua)) return 'iOS';
  if (/Mac OS X/.test(ua)) return 'macOS';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Linux/.test(ua)) return 'Linux';
  return null;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function lineCount(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'line' : 'lines'}`;
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function newSalt(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

export function ReportProblemPage(): JSX.Element {
  const { data: info, error: infoError } = useQuery({
    queryKey: ['problem-report'],
    queryFn: () => api.problemReport(),
    refetchInterval: 15_000,
  });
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

  const sources = info?.sources ?? [];
  const reporter = {
    label: info?.reporter ?? 'Patch',
    os: getDesktopBridge()?.systemVersion ?? browserOs(),
  };
  const versionsText = info ? versionsMarkdown(info.versions, reporter) : '';

  function collect(source: string, h: Hours): void {
    setCollected((c) => ({ ...c, [source]: { state: 'collecting' } }));
    api
      .problemReportLog({ source, hours: Number(h), salt })
      .then((log) => setCollected((c) => ({ ...c, [source]: { state: 'ready', log } })))
      .catch((e: unknown) => {
        setCollected((c) => ({ ...c, [source]: { state: 'failed', message: problemText(e) } }));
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

  // A new window re-collects every ticked log, so what is previewed is what is sent.
  function changeHours(next: Hours): void {
    setHours(next);
    for (const id of ticked) collect(id, next);
  }

  // A source that has gone (device unlinked, host removed) leaves the report.
  useEffect(() => {
    if (!info) return;
    const live = new Set(info.sources.filter((s) => !s.unavailable).map((s) => s.id));
    setTicked((t) => (t.every((id) => live.has(id)) ? t : t.filter((id) => live.has(id))));
  }, [info]);

  const chosenLogs = ticked
    .map((id) => collected[id])
    .filter((c): c is Extract<Collected, { state: 'ready' }> => c?.state === 'ready')
    .map((c) => c.log);
  const stillCollecting = ticked.some((id) => collected[id]?.state !== 'ready');
  const canOpen = info !== undefined && title.trim() !== '' && !stillCollecting && !opening;

  async function open(): Promise<void> {
    if (!info) return;
    setOpening(true);
    setProblem(null);
    try {
      const name = zipName(new Date());
      const body = issueBody({
        description,
        versions: withVersions ? versionsText : null,
        logs:
          chosenLogs.length > 0
            ? { files: chosenLogs.map((l) => l.file), zip: name, hours: Number(hours) }
            : null,
      });
      let zip: Opened['zip'] = null;
      if (chosenLogs.length > 0) {
        const bytes = reportZip(chosenLogs);
        const bridge = getDesktopBridge();
        if (bridge?.saveDownload) {
          zip = { name, path: await bridge.saveDownload(name, bytes) };
        } else {
          const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = name;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
          zip = { name, path: null };
        }
      }
      const link = newIssueUrl(info.repo, title.trim(), body);
      if (!link.inLink) await navigator.clipboard.writeText(body);
      window.open(link.url, '_blank', 'noopener');
      setOpened({ url: link.url, zip, onClipboard: !link.inLink });
    } catch (e) {
      setProblem(problemText(e));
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
  }

  function sourceSub(s: ReportSource): JSX.Element | string | undefined {
    if (s.unavailable) return s.unavailable;
    const c = collected[s.id];
    if (!ticked.includes(s.id)) return c?.state === 'failed' ? c.message : undefined;
    if (!c || c.state === 'collecting') return 'Collecting…';
    if (c.state === 'failed') return c.message;
    return (
      <>
        {lineCount(c.log.lines)} · {formatBytes(c.log.bytes)}
        {c.log.trimmed ? ' (newest only)' : ''} ·{' '}
        <button
          type="button"
          className="set-link"
          data-testid={`report-preview-${s.file}`}
          onClick={() => setPreview(s.id)}
        >
          Preview
        </button>
      </>
    );
  }

  const describe = (
    <Group>
      <div className="set-row stack set-form">
        <label className="set-field">
          <span className="set-row-title">Title</span>
          <input
            value={title}
            data-testid="report-title"
            disabled={opened !== null}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label className="set-field">
          <span className="set-row-title">What happened</span>
          <textarea
            value={description}
            rows={5}
            data-testid="report-description"
            disabled={opened !== null}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
      </div>
    </Group>
  );

  if (opened) {
    return (
      <SettingsPage title="Report a problem" testid="settings-report">
        {describe}
        <Group label="Finish on GitHub" testid="report-opened">
          <Row
            title="The issue is open in your browser"
            sub={
              <>
                {opened.onClipboard
                  ? 'The report is on your clipboard: paste it into the issue. '
                  : ''}
                {opened.zip ? (
                  <>
                    Drag <span className="set-code">{opened.zip.name}</span> into its comment box,
                    then submit it.
                  </>
                ) : (
                  'Submit it there.'
                )}
              </>
            }
          />
          <div className="set-row">
            <div className="set-actions start">
              {opened.zip?.path ? (
                <button
                  type="button"
                  className="btn"
                  data-testid="report-show-zip"
                  onClick={() => {
                    const path = opened.zip?.path;
                    if (path) void getDesktopBridge()?.openPath?.(path, 'folder');
                  }}
                >
                  Show the zip
                </button>
              ) : null}
              <button
                type="button"
                className="btn"
                data-testid="report-open-again"
                onClick={() => window.open(opened.url, '_blank', 'noopener')}
              >
                Open the issue again
              </button>
              <span className="set-spacer" />
              <button type="button" className="btn" data-testid="report-done" onClick={reset}>
                Done
              </button>
            </div>
          </div>
        </Group>
      </SettingsPage>
    );
  }

  const previewSource =
    preview && preview !== 'versions' ? sources.find((s) => s.id === preview) : null;
  const previewLog =
    previewSource && collected[previewSource.id]?.state === 'ready'
      ? (collected[previewSource.id] as Extract<Collected, { state: 'ready' }>).log
      : null;

  return (
    <SettingsPage title="Report a problem" testid="settings-report">
      {describe}
      {infoError ? (
        <p className="set-error" role="alert" data-testid="report-info-error">
          {problemText(infoError)}
        </p>
      ) : null}
      {info ? (
        <Group label="Include" testid="report-include">
          <Row
            title="App and system versions"
            sub={
              <>
                Each device ·{' '}
                <button
                  type="button"
                  className="set-link"
                  data-testid="report-preview-versions"
                  onClick={() => setPreview('versions')}
                >
                  Preview
                </button>
              </>
            }
            testid="report-item-versions"
          >
            <input
              type="checkbox"
              className="set-check"
              aria-label="Include app and system versions"
              checked={withVersions}
              data-testid="report-tick-versions"
              onChange={(e) => setWithVersions(e.target.checked)}
            />
          </Row>
          {!info.developerLogging ? (
            <Row
              title="Developer logging is off"
              sub={
                <>
                  Phone and desktop logs need it. Turn it on with{' '}
                  <span className="set-code">patch settings set developer-logging on</span>, make
                  the problem happen again, then come back.
                </>
              }
              testid="report-logging-off"
            />
          ) : null}
          <Row title="Logs from the last">
            <Pills
              options={HOUR_OPTIONS}
              value={hours}
              onChange={changeHours}
              labels={HOUR_LABELS}
              label="Logs from the last"
              testid="report-hours"
            />
          </Row>
          {sources.map((s) => (
            <Row
              key={s.id}
              title={`${sourceTitle(s)}${s.current ? ' (this one)' : ''}`}
              sub={sourceSub(s)}
              className={s.unavailable ? 'set-row-off' : undefined}
              testid={`report-item-${s.file}`}
            >
              <input
                type="checkbox"
                className="set-check"
                aria-label={`Include ${s.label}`}
                checked={ticked.includes(s.id)}
                disabled={s.unavailable !== undefined}
                data-testid={`report-tick-${s.file}`}
                onChange={(e) => tick(s, e.target.checked)}
              />
            </Row>
          ))}
        </Group>
      ) : null}
      <Note testid="report-public">
        The issue is public on GitHub. Paths, emails, addresses, keys and ids are removed from the
        logs; check each one with Preview. Nothing is sent until you open the issue.
      </Note>
      {problem ? (
        <p className="set-error" role="alert" data-testid="report-error">
          {problem}
        </p>
      ) : null}
      <Group>
        <div className="set-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="report-open"
            disabled={!canOpen}
            onClick={() => void open()}
          >
            {opening ? 'Opening…' : 'Open on GitHub'}
          </button>
        </div>
      </Group>
      {preview !== null ? (
        <ModalOverlay testId="report-preview-overlay">
          <div className="modal-backdrop" onClick={() => setPreview(null)} />
          <div
            className="modal-card report-preview"
            role="dialog"
            aria-modal="true"
            aria-label="Preview"
            data-testid="report-preview"
          >
            <h2 className="modal-title">
              {preview === 'versions'
                ? 'App and system versions'
                : previewSource
                  ? sourceTitle(previewSource)
                  : ''}
            </h2>
            <p className="modal-message">
              {preview === 'versions'
                ? 'Goes in the issue text.'
                : previewLog
                  ? `Exactly what goes in the zip: ${lineCount(previewLog.lines)}${
                      previewLog.from !== null && previewLog.to !== null
                        ? ` from ${clock(previewLog.from)} to ${clock(previewLog.to)}`
                        : ''
                    }, after scrubbing.`
                  : ''}
            </p>
            <pre className="report-pre" data-testid="report-preview-text">
              {preview === 'versions' ? versionsText : (previewLog?.content ?? '')}
            </pre>
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                data-testid="report-leave-out"
                onClick={() => {
                  if (preview === 'versions') setWithVersions(false);
                  else setTicked((t) => t.filter((id) => id !== preview));
                  setPreview(null);
                }}
              >
                Leave out
              </button>
              <button
                type="button"
                className="btn btn-primary"
                data-testid="report-preview-done"
                onClick={() => setPreview(null)}
              >
                Done
              </button>
            </div>
          </div>
        </ModalOverlay>
      ) : null}
    </SettingsPage>
  );
}
