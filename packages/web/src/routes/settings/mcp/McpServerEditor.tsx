// The form that edits one MCP server: Patch's own, or one of Claude Code's.

import { writeShared } from '@patch/client';
import type { JSX } from 'react';
import { useState } from 'react';
import { withVoiceToolSwitch, type McpServerConfig, type McpToolInfo } from '@patch/wire';
import { api } from '../../../api/rest.js';
import { Toggle } from '../../../components/Toggle.js';
import { McpToken } from '../McpToken.js';
import { Row } from '../ui.js';
import { envToLines, joinCommandLine, parseEnvLines, splitCommandLine } from './commandLine.js';
import { Select } from '../../../components/Select.js';

type Transport = 'command' | 'url';

export function McpServerEditor({
  initial,
  tools,
  problem: readProblem = null,
  lockName = false,
  onSave,
  onCancel,
  onRemove,
}: {
  initial: McpServerConfig;
  /** What a host last read from this server. */
  tools: McpToolInfo[] | undefined;
  /** Why some host could not read it. */
  problem?: string | null;
  /** The name is the server's key where it lives, so it is shown and not changed. */
  lockName?: boolean;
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
  const [voiceOff, setVoiceOff] = useState(initial.voiceOff);
  const [token, setToken] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(): Promise<void> {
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
    // A token typed into the form is stored on the account first; empty keeps the one held.
    if (transport === 'url' && token.trim() !== '') {
      if (!(await writeShared('MCP token', () => api.setMcpToken(url.trim(), token.trim()))))
        return;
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
        void submit();
      }}
    >
      <label className="set-field">
        <span className="set-row-title">Name</span>
        <input
          value={name}
          data-testid="mcp-editor-name"
          placeholder="home-assistant"
          disabled={lockName}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>
      <label className="set-field">
        <span className="set-row-title">Reached by</span>
        <Select
          value={transport}
          data-testid="mcp-editor-transport"
          onChange={(e) => setTransport(e.target.value as Transport)}
        >
          <option value="url">Address (remote server)</option>
          <option value="command">Command (runs on each host)</option>
        </Select>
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
          <McpToken url={url.trim()} value={token} onChange={setToken} />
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
      {readProblem !== null ? (
        <p className="set-error" data-testid="mcp-editor-read-problem">
          {readProblem}
        </p>
      ) : null}
      {tools !== undefined && tools.length > 0 ? (
        <div className="set-field" data-testid="mcp-editor-tools">
          <span className="set-row-title">Tools for the voice</span>
          {tools.map((t) => (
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
