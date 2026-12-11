// Settings → Provider settings: what the account tells each AI provider's own
// tooling, the same on every host — the provider's own knobs, the prompts Patch
// adds to Claude Code, and Claude Code's settings.json.

import type { JSX } from 'react';
import { useState } from 'react';
import {
  PROVIDERS,
  ownSettingsGroups,
  type OwnSettingsGroup,
  type ProviderDescriptor,
  type ProviderSettingDescriptor,
} from '@patch/wire';
import { isSubmitChord } from '../../lib/submitChord.js';
import { shortcutLabel } from '../../lib/shortcuts.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { usePresenceStore } from '../../stores/presenceStore.js';
import { PromptRow } from './PromptRow.js';
import { patchShared } from './sharedWrite.js';
import { Group, Note, Row, SettingsPage } from './ui.js';

export function ProviderSettingsPage(): JSX.Element {
  return (
    <SettingsPage
      intro="What each provider's own tooling is told, the same on every host."
      title="Provider settings"
      testid="settings-provider-settings"
    >
      <ProviderOwnSettings />
      <LayersGroup />
      <ClaudeSettingsEditor />
    </SettingsPage>
  );
}

/**
 * Each provider's own settings (spec/10 § Provider settings), from the
 * provider registry: a provider with none shows no group, unless it carries a
 * note saying it has none (Codex keeps its sessions until they are deleted). The value shown is
 * the user's choice if there is one, else what the account's Claude Code settings
 * hold, else the provider's default; Patch writes nothing until
 * the user chooses.
 */
export function ProviderOwnSettings(): JSX.Element {
  const acpAgents = usePreferencesStore((s) => s.preferences.acpAgents);
  return (
    <>
      {ownSettingsGroups(acpAgents).map((g) => (
        <Group key={g.id} label={`${g.label} settings`} testid={`provider-settings-${g.id}`}>
          {g.settings.map((setting) => (
            <ProviderSettingRow key={setting.key} group={g} setting={setting} />
          ))}
          {g.note !== undefined ? (
            <Note testid={`provider-settings-note-${g.id}`}>{g.note}</Note>
          ) : null}
        </Group>
      ))}
    </>
  );
}

/** A dotted path's number in a JSON document, or undefined. */
function numberAt(doc: unknown, key: string): number | undefined {
  let at = doc;
  for (const part of key.split('.')) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'number' ? at : undefined;
}

function ProviderSettingRow({
  group,
  setting,
}: {
  group: OwnSettingsGroup;
  setting: ProviderSettingDescriptor;
}): JSX.Element {
  const chosen = usePreferencesStore(
    (s) => s.preferences.providerSettings[group.id]?.[setting.key],
  );
  const loaded = usePreferencesStore((s) => s.loaded);
  const claudeText = usePreferencesStore((s) => s.preferences.claudeSettingsJson);
  const reportedByHost = (PROVIDERS as readonly ProviderDescriptor[]).some(
    (p) => p.id === group.id && p.ownSettingsReportedByHost,
  );
  let value: number | null = setting.providerDefault;
  let source = `${group.label}'s own default`;
  if (chosen !== undefined) {
    value = chosen;
    source = 'Chosen here';
  } else if (reportedByHost && claudeText.trim() !== '') {
    const own = numberAt(JSON.parse(claudeText), setting.key);
    if (own !== undefined) {
      value = own;
      source = 'Set in the Claude Code settings below';
    }
  }
  function commit(n: number): void {
    if (!Number.isInteger(n) || n === value) return;
    void patchShared(setting.label.toLowerCase(), {
      providerSettings: {
        ...usePreferencesStore.getState().preferences.providerSettings,
        [group.id]: {
          ...usePreferencesStore.getState().preferences.providerSettings[group.id],
          [setting.key]: n,
        },
      },
    });
  }
  const id = `provider-setting-${group.id}-${setting.key}`;
  const label = `${group.label}: ${setting.label}`;
  return (
    <Row title={setting.label} sub={`${source}. ${setting.description}`} testid={id}>
      {setting.kind === 'toggle' ? (
        <input
          type="checkbox"
          className="set-check"
          aria-label={label}
          data-testid={`${id}-input`}
          checked={value === 1}
          disabled={!loaded}
          onChange={(e) => commit(e.target.checked ? 1 : 0)}
        />
      ) : (
        <>
          <input
            type="number"
            min={setting.min}
            max={setting.max}
            className="set-num"
            aria-label={label}
            data-testid={`${id}-input`}
            key={value ?? 'none'}
            defaultValue={value ?? ''}
            placeholder={value === null ? 'No limit' : undefined}
            disabled={!loaded}
            onBlur={(e) => {
              if (e.target.value !== '') commit(Number(e.target.value));
            }}
            onKeyDown={(e) => {
              const raw = (e.target as HTMLInputElement).value;
              if (e.key === 'Enter' && raw !== '') commit(Number(raw));
            }}
          />
          <span className="set-unit">{setting.kind === 'days' ? 'days' : 'MB'}</span>
        </>
      )}
    </Row>
  );
}

/**
 * The account's Claude Code `settings.json` (spec/02 § Provider settings): one
 * text for every host, whose top-level keys each host lays over its own file.
 * Save sends the text to the server, which refuses what is not a JSON object;
 * the editor closes when it is accepted and stays open with the text when not.
 */
export function ClaudeSettingsEditor(): JSX.Element {
  const value = usePreferencesStore((s) => s.preferences.claudeSettingsJson);
  const loaded = usePreferencesStore((s) => s.loaded);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const id = 'claude-settings';

  async function save(): Promise<void> {
    if (draft === null || draft === value || saving) return;
    setSaving(true);
    const ok = await patchShared('Claude Code settings', { claudeSettingsJson: draft });
    setSaving(false);
    if (ok) setDraft(null);
  }

  return (
    <Group testid={id}>
      <div className={`set-row${draft === null ? '' : ' stack'}`} data-testid={`${id}-row`}>
        <div className="set-row-head">
          <div className="set-row-text">
            <span className="set-row-title">Claude Code advanced settings</span>
            <span className="set-sub">
              {value.trim() === '' ? 'Using defaults' : 'Customised'}. Each host takes these keys
              over its own settings.json.
            </span>
          </div>
          {draft === null ? (
            <button
              type="button"
              className="set-btn"
              data-testid={`${id}-edit`}
              disabled={!loaded}
              onClick={() => setDraft(value)}
            >
              Edit
            </button>
          ) : null}
        </div>
        {draft !== null ? (
          <>
            <textarea
              className="claude-settings-json"
              aria-label="Claude Code settings.json"
              data-testid={`${id}-json`}
              rows={14}
              placeholder="{}"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (!isSubmitChord(e)) return;
                e.preventDefault();
                void save();
              }}
            />
            <div className="set-actions">
              <button
                type="button"
                className="set-btn ghost"
                data-testid={`${id}-cancel`}
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="set-btn primary"
                data-testid={`${id}-save`}
                disabled={draft === value || saving}
                title={shortcutLabel('⌘↵')}
                onClick={() => void save()}
              >
                Save
              </button>
            </div>
          </>
        ) : null}
      </div>
    </Group>
  );
}

/**
 * The layers Patch adds on top of bare Claude Code (spec/14 § Agent behavior),
 * each opened in an editor from its row.
 */
function LayersGroup(): JSX.Element {
  const preferences = usePreferencesStore((s) => s.preferences);
  // The built-in tools guidance is the host's own text; any host that has
  // reported can show it. A default nobody can read is a hidden directive
  // (`principles.md § No system-prompt injection`), so the row shows it.
  const toolsDefault = usePresenceStore(
    (s) =>
      Object.values(s.hosts).find((h) => h.host?.harnessToolsPromptDefault !== undefined)?.host
        ?.harnessToolsPromptDefault ?? '',
  );
  return (
    <Group label="Added to Claude Code" testid="harness-config">
      <PromptRow
        id="tools"
        title="Patch tools guidance"
        sub="How agents are told to use Patch's own tools. Empty turns it off."
        defaultText={toolsDefault}
        current={preferences.harnessToolsPrompt ?? toolsDefault}
        onSave={(text) => patchShared('tools prompt', { harnessToolsPrompt: text })}
        onDefault={() => patchShared('tools prompt', { harnessToolsPrompt: null })}
        allowEmpty
        emptyLabel="Off: agents get no guidance on Patch's tools."
      />
      <PromptRow
        id="system"
        title="System prompt"
        sub="Replaces Claude Code's own system prompt in every chat. Default leaves it alone."
        defaultText=""
        current={preferences.harnessSystemPrompt}
        onSave={(text) => patchShared('system prompt', { harnessSystemPrompt: text })}
        onDefault={() => patchShared('system prompt', { harnessSystemPrompt: '' })}
        emptyLabel="Claude Code's own system prompt."
      />
    </Group>
  );
}
