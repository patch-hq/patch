// Settings → Tools: the MCP servers every host wires into every chat it runs,
// beside Patch's own tools server, which is on unless switched off here.
//
// The list is the account's (`harnessMcpServers` in the shared settings, spec/01
// § Settings): every edit sends the WHOLE list to the server, checked against
// the wire's own `McpServerList` first so a bad name or a duplicate is refused
// here, in the wire's words. Hosts report what they read from each server; a
// host that cannot run one is named, as a problem, and is never a place to edit.

import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/rest.js';
import { usePreferencesStore, useExperimental } from '../../stores/preferencesStore.js';
import { patchShared, problemText, writeShared } from './sharedWrite.js';
import {
  McpServerList,
  TOOL_GROUPS,
  mcpServerSummary,
  mcpToolsAcrossHosts,
  voiceToolCount,
  voiceToolCountNote,
  withVoiceToolSwitch,
  type McpServerConfig,
  type McpServerTools,
  errorCopy,
} from '@patch/wire';
import { useUiStore } from '../../stores/uiStore.js';
import { Toggle } from '../../components/Toggle.js';
import { usePresenceStore, type HostPresence } from '../../stores/presenceStore.js';
import { hostLabel, sortHosts } from './hostScope.js';
import { Group, Note, Row, SettingsPage } from './ui.js';

/**
 * `npx -y @playwright/mcp --headless` → command + args. Quotes group words and
 * may sit inside one (`--root="/my dir"`); inside double quotes `\"` and `\\`
 * are escapes, inside single quotes nothing is.
 */
export function splitCommandLine(line: string): string[] {
  const out: string[] = [];
  let word = '';
  let started = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      const next = line[i + 1];
      if (c === '\\' && (next === '"' || next === '\\')) {
        word += next;
        i++;
      } else if (c === '"') quote = null;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push(word);
      word = '';
      started = false;
    } else {
      word += c;
      started = true;
    }
  }
  if (started) out.push(word);
  return out;
}

/** The reverse, quoting any word that is empty or holds a space or a quote. */
export function joinCommandLine(words: string[]): string {
  return words
    .map((w) =>
      /[\s"']/.test(w) || w === '' ? `"${w.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : w,
    )
    .join(' ');
}

/** `KEY=VALUE` lines → env. A line with no `=` is an error, named. */
export function parseEnvLines(text: string): { env: Record<string, string> } | { error: string } {
  const env: Record<string, string> = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) return { error: `Environment line "${line}" is not KEY=VALUE` };
    env[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return { env };
}

export function envToLines(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

/** The first thing the wire's schema says is wrong with a list, or null. */
export function mcpListProblem(list: McpServerConfig[]): string | null {
  const parsed = McpServerList.safeParse(list);
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  if (!issue) return 'Invalid MCP server list';
  const field = issue.path.filter((p) => typeof p === 'string').join('.');
  if (field === 'name' && issue.code === 'invalid_string') {
    return 'Name may only use letters, digits, - and _ (at most 64)';
  }
  if (field === 'command') return 'Command is required';
  if (field === 'url') return 'URL must be a full address, like http://home.local:8123/api/mcp';
  return issue.message;
}

export function McpPage(): JSX.Element {
  const [adding, setAdding] = useState(false);
  const loaded = usePreferencesStore((s) => s.loaded);
  return (
    <SettingsPage
      intro="Outside tools every chat gets on any host, beside Patch's own."
      title="Tools (MCP)"
      testid="settings-mcp"
      actions={
        loaded ? (
          <button
            type="button"
            className="btn btn-primary"
            data-testid="mcp-add"
            onClick={() => setAdding(true)}
            disabled={adding}
          >
            Add MCP server
          </button>
        ) : null
      }
    >
      <ServerList adding={adding} onAddDone={() => setAdding(false)} />
      <HostProblems />
    </SettingsPage>
  );
}

/** Built-in groups that belong to the Screens and TV experiment. */
const SCREEN_GROUPS: readonly string[] = ['screens', 'tv'];

const labelled = (hosts: HostPresence[]) =>
  sortHosts(hosts).map((h) => ({ label: hostLabel(h), mcpTools: h.host?.mcpTools }));

/** Only when something is wrong: a host that could not run a server, or skipped one of Claude's own. */
function HostProblems(): JSX.Element | null {
  const hosts = usePresenceStore((s) => s.hosts);
  const all = Object.values(hosts);
  const { problems } = mcpToolsAcrossHosts(labelled(all));
  const skipped = sortHosts(all).flatMap((h) =>
    (h.host?.unsupportedMcpEntries ?? []).map((u) => ({ host: hostLabel(h), ...u })),
  );
  if (problems.length === 0 && skipped.length === 0) return null;
  return (
    <Group label="Needs attention" testid="mcp-problems">
      {problems
        .filter((p, i) => problems.findIndex((q) => q.name === p.name && q.error === p.error) === i)
        .map((p) => (
          <Row
            key={`${p.host}/${p.name}`}
            title={p.name}
            sub={p.error}
            testid={`mcp-problem-${p.name}`}
          />
        ))}
      {skipped.map((u) => (
        <Row
          key={`${u.host}/${u.name}`}
          title={u.name}
          sub={`In Claude's config on ${u.host}, not loaded: ${u.reason}`}
          testid={`mcp-claude-skipped-${u.name}`}
        />
      ))}
    </Group>
  );
}

/** The two switches of a row: whether the voice has it, and whether every chat's agent has it. */
function Switches({
  voice,
  agent,
  voiceTestid,
  agentTestid,
  onVoice,
  onAgent,
}: {
  voice?: boolean;
  agent?: boolean;
  voiceTestid: string;
  agentTestid: string;
  onVoice?: (next: boolean) => void;
  onAgent?: (next: boolean) => void;
}): JSX.Element {
  return (
    <div className="mcp-switches">
      <label className="mcp-switch">
        <span className="set-sub">Voice</span>
        {voice === undefined || !onVoice ? (
          <span className="set-sub">–</span>
        ) : (
          <Toggle checked={voice} testid={voiceTestid} ariaLabel="Voice" onChange={onVoice} />
        )}
      </label>
      <label className="mcp-switch">
        <span className="set-sub">Agent</span>
        {agent === undefined || !onAgent ? (
          <span className="set-sub">–</span>
        ) : (
          <Toggle checked={agent} testid={agentTestid} ariaLabel="Agent" onChange={onAgent} />
        )}
      </label>
    </div>
  );
}

function ServerList({
  adding,
  onAddDone,
}: {
  adding: boolean;
  onAddDone: () => void;
}): JSX.Element {
  const [editing, setEditing] = useState<string | null>(null);
  const pushError = useUiStore((s) => s.pushError);
  const preferences = usePreferencesStore((s) => s.preferences);
  const hosts = usePresenceStore((s) => s.hosts);
  const servers = preferences.harnessMcpServers;
  const groupsOff = preferences.voiceToolGroupsOff;
  const agentGroupsOff = preferences.agentToolGroupsOff;
  const { read } = mcpToolsAcrossHosts(labelled(Object.values(hosts)));
  const screensOn = useExperimental('experimentalScreens');

  /** Validate and send the whole list; returns why it was not sent, or null. */
  function save(next: McpServerConfig[]): string | null {
    const problem = mcpListProblem(next);
    if (problem) return problem;
    void patchShared('tools', { harnessMcpServers: next });
    return null;
  }
  const saveQuiet = (next: McpServerConfig[]): void => {
    const problem = save(next);
    if (problem !== null) pushError(errorCopy.failed('save'), { detail: problem });
  };

  return (
    <>
      <Group label="Built in" testid="mcp-builtin">
        <Row title="Patch tools" sub="Built-in MCP server" testid="mcp-server-patch">
          <Switches
            agent={preferences.patchMcpEnabled}
            voiceTestid="mcp-server-patch-voice"
            agentTestid="mcp-server-patch-enabled"
            onAgent={(next) => void patchShared('tools', { patchMcpEnabled: next })}
          />
        </Row>
        {TOOL_GROUPS.filter((g) => screensOn || !SCREEN_GROUPS.includes(g.id)).map((g) => (
          <Row key={g.id} title={g.label} sub={g.description} testid={`mcp-group-${g.id}`}>
            <Switches
              voice={!groupsOff.includes(g.id)}
              agent={!agentGroupsOff.includes(g.id)}
              voiceTestid={`mcp-group-${g.id}-voice`}
              agentTestid={`mcp-group-${g.id}-agent`}
              onVoice={(on) =>
                void patchShared('tools', {
                  voiceToolGroupsOff: on
                    ? groupsOff.filter((x) => x !== g.id)
                    : [...groupsOff, g.id],
                })
              }
              onAgent={(on) =>
                void patchShared('tools', {
                  agentToolGroupsOff: on
                    ? agentGroupsOff.filter((x) => x !== g.id)
                    : [...agentGroupsOff, g.id],
                })
              }
            />
          </Row>
        ))}
      </Group>
      <Group label="MCP servers" testid="mcp-servers">
        {servers.map((s, i) =>
          editing === s.name ? (
            <ServerEditor
              key={s.name}
              initial={s}
              tools={read[s.name]}
              onCancel={() => setEditing(null)}
              onSave={(next) => {
                const problem = save(servers.map((x, j) => (j === i ? next : x)));
                if (problem === null) setEditing(null);
                return problem;
              }}
              onRemove={async () => {
                const ok = await useUiStore.getState().confirm({
                  title: `Remove ${s.name}`,
                  message: `Remove the ${s.name} MCP server? New chats and calls on every host stop getting its tools.`,
                  confirmLabel: 'Remove',
                  danger: true,
                });
                if (!ok) return;
                const problem = save(servers.filter((_, j) => j !== i));
                if (problem === null) setEditing(null);
                else pushError(errorCopy.failed('save'), { detail: problem });
              }}
            />
          ) : (
            <Row
              key={s.name}
              title={s.name}
              sub={
                <>
                  {mcpServerSummary(s, read[s.name]) !== '' ? (
                    <>
                      <span data-testid={`mcp-server-${s.name}-summary`}>
                        {mcpServerSummary(s, read[s.name])}
                      </span>
                      {' · '}
                    </>
                  ) : null}
                  <span className="mono">{serverTarget(s)}</span>
                </>
              }
              testid={`mcp-server-${s.name}`}
              onClick={() => setEditing(s.name)}
            >
              {'url' in s && s.tokenSecret === undefined ? <McpSignIn url={s.url} /> : null}
              <Switches
                voice={s.voice}
                agent={s.enabled}
                voiceTestid={`mcp-server-${s.name}-voice`}
                agentTestid={`mcp-server-${s.name}-enabled`}
                onVoice={(next) =>
                  saveQuiet(servers.map((x, j) => (j === i ? { ...x, voice: next } : x)))
                }
                onAgent={(next) =>
                  saveQuiet(servers.map((x, j) => (j === i ? { ...x, enabled: next } : x)))
                }
              />
            </Row>
          ),
        )}
        {adding ? (
          <ServerEditor
            initial={{
              name: '',
              command: '',
              args: [],
              env: {},
              enabled: true,
              voice: true,
              voiceOff: [],
            }}
            tools={undefined}
            onCancel={onAddDone}
            onSave={(next) => {
              const problem = save([...servers, next]);
              if (problem === null) onAddDone();
              return problem;
            }}
          />
        ) : null}
        <Note testid="mcp-voice-count">
          {voiceToolCountNote(voiceToolCount(servers, groupsOff, read))}
        </Note>
      </Group>
    </>
  );
}

/**
 * Signing in to a remote server by OAuth. The server runs it and holds the
 * tokens, so one sign-in serves every host that lists the same address.
 */
function McpSignIn({ url }: { url: string }): JSX.Element {
  const held = usePreferencesStore((s) => s.shared?.secrets.mcpOAuth)?.find((x) => x.url === url);
  // `looks` counts polls so each one re-runs the effect, even for the same sign-in.
  const [waiting, setWaiting] = useState<{ id: string; looks: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  useEffect(() => {
    if (waiting === null) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await api.mcpOAuthStatus(waiting.id);
          if (!live.current) return;
          if (res.status === 'waiting') setWaiting({ id: waiting.id, looks: waiting.looks + 1 });
          else {
            if (res.status === 'failed') setError(res.message);
            setWaiting(null);
          }
        } catch (e) {
          if (!live.current) return;
          setError(problemText(e));
          setWaiting(null);
        }
      })();
    }, 2000);
    return () => clearTimeout(timer);
  }, [waiting]);

  async function start(): Promise<void> {
    setError(null);
    try {
      const started = await api.mcpOAuthStart(url);
      window.open(started.url, '_blank', 'noopener');
      setWaiting({ id: started.signInId, looks: 0 });
    } catch (e) {
      setError(problemText(e));
    }
  }

  return (
    <span className="set-inline" onClick={(e) => e.stopPropagation()}>
      {error ? (
        <span className="set-error" role="alert" data-testid="mcp-signin-error">
          {error}
        </span>
      ) : null}
      {held ? (
        <span
          className={held.error ? 'set-error' : 'set-sub'}
          data-testid="mcp-signin-state"
          title={held.error}
        >
          {held.error ? 'Sign-in needs renewing' : 'Signed in'}
        </span>
      ) : waiting !== null ? (
        <span className="set-sub" data-testid="mcp-signin-waiting">
          Waiting for the browser
        </span>
      ) : null}
      {held ? (
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="mcp-signout"
          onClick={() => void writeShared('sign out', () => api.mcpOAuthSignOut(url))}
        >
          Sign out
        </button>
      ) : null}
      {!held || held.error ? (
        <button
          type="button"
          className="btn"
          data-testid="mcp-signin"
          disabled={waiting !== null}
          onClick={() => void start()}
        >
          {held ? 'Sign in again' : 'Sign in'}
        </button>
      ) : null}
    </span>
  );
}

/** Where a server is reached: its command line, or its address. */
function serverTarget(s: McpServerConfig): string {
  return 'url' in s ? s.url : joinCommandLine([s.command, ...s.args]);
}

type Transport = 'command' | 'url';

function ServerEditor({
  initial,
  tools,
  onSave,
  onCancel,
  onRemove,
}: {
  initial: McpServerConfig;
  /** What a host last read from this server. */
  tools: McpServerTools | undefined;
  /** Returns the reason it was not saved, or null. */
  onSave: (next: McpServerConfig) => string | null;
  onCancel: () => void;
  onRemove?: () => void;
}): JSX.Element {
  const [name, setName] = useState(initial.name);
  const [transport, setTransport] = useState<Transport>('url' in initial ? 'url' : 'command');
  const [commandLine, setCommandLine] = useState(
    'command' in initial && initial.command !== ''
      ? joinCommandLine([initial.command, ...initial.args])
      : '',
  );
  const [envText, setEnvText] = useState('env' in initial ? envToLines(initial.env) : '');
  const [url, setUrl] = useState('url' in initial ? initial.url : '');
  const [tokenSecret, setTokenSecret] = useState(
    'url' in initial ? (initial.tokenSecret ?? '') : '',
  );
  const [voiceOff, setVoiceOff] = useState(initial.voiceOff);
  const [problem, setProblem] = useState<string | null>(null);

  function submit(): void {
    const base = {
      name: name.trim(),
      enabled: initial.enabled,
      voice: initial.voice,
      voiceOff,
    };
    let next: McpServerConfig;
    if (transport === 'url') {
      next = {
        ...base,
        url: url.trim(),
        ...(tokenSecret.trim() !== '' ? { tokenSecret: tokenSecret.trim() } : {}),
      };
    } else {
      const env = parseEnvLines(envText);
      if ('error' in env) {
        setProblem(env.error);
        return;
      }
      const [command = '', ...args] = splitCommandLine(commandLine);
      next = { ...base, command, args, env: env.env };
    }
    const result = onSave(next);
    setProblem(result);
  }

  return (
    <form
      className="set-row stack set-form"
      data-testid="mcp-editor"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label className="set-field">
        <span className="set-row-title">Name</span>
        <input
          value={name}
          data-testid="mcp-editor-name"
          placeholder="home-assistant"
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Reached by</span>
        <select
          value={transport}
          data-testid="mcp-editor-transport"
          onChange={(e) => setTransport(e.target.value as Transport)}
        >
          <option value="url">Address (remote server)</option>
          <option value="command">Command (runs on each host)</option>
        </select>
      </label>
      {transport === 'url' ? (
        <>
          <label className="set-field">
            <span className="set-row-title">Address</span>
            <input
              className="mono"
              value={url}
              data-testid="mcp-editor-url"
              placeholder="http://homeassistant.local:8123/api/mcp"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="set-field">
            <span className="set-row-title">Token secret</span>
            <input
              className="mono"
              value={tokenSecret}
              data-testid="mcp-editor-token-secret"
              placeholder="HOME_ASSISTANT_TOKEN"
              onChange={(e) => setTokenSecret(e.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className="set-field">
            <span className="set-row-title">Command</span>
            <input
              className="mono"
              value={commandLine}
              data-testid="mcp-editor-command"
              placeholder="npx @playwright/mcp --headless"
              onChange={(e) => setCommandLine(e.target.value)}
            />
          </label>
          <label className="set-field">
            <span className="set-row-title">Environment</span>
            <textarea
              value={envText}
              rows={3}
              data-testid="mcp-editor-env"
              placeholder="KEY=VALUE"
              onChange={(e) => setEnvText(e.target.value)}
            />
          </label>
        </>
      )}
      {tools !== undefined && 'tools' in tools && tools.tools.length > 0 ? (
        <div className="set-field" data-testid="mcp-editor-tools">
          <span className="set-row-title">Tools for the voice</span>
          {tools.tools.map((t) => (
            <Row key={t.name} title={t.name} sub={t.description} testid={`mcp-tool-${t.name}`}>
              <Toggle
                checked={!voiceOff.includes(t.name)}
                testid={`mcp-tool-${t.name}-voice`}
                ariaLabel={`${t.name} for the voice`}
                onChange={(on) =>
                  setVoiceOff(withVoiceToolSwitch({ voiceOff }, t.name, on).voiceOff)
                }
              />
            </Row>
          ))}
        </div>
      ) : null}
      {problem ? (
        <p className="set-error" role="alert" data-testid="mcp-editor-error">
          {problem}
        </p>
      ) : null}
      <div className="set-actions">
        {onRemove ? (
          <button
            type="button"
            className="btn btn-ghost btn-danger"
            data-testid="mcp-editor-remove"
            onClick={onRemove}
          >
            Remove
          </button>
        ) : null}
        <span className="set-spacer" />
        <button
          type="button"
          className="btn btn-ghost"
          data-testid="mcp-editor-cancel"
          onClick={onCancel}
        >
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" data-testid="mcp-editor-save">
          Save
        </button>
      </div>
    </form>
  );
}
