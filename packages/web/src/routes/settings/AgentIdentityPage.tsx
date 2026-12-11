import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { usePreferencesStore } from '../../stores/preferencesStore.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Group, Row, SettingsPage } from './ui.js';
import { patchShared } from './sharedWrite.js';
import { Toggle } from '../../components/Toggle.js';
import { errorCopy } from '@patch/wire';

const CLOUDFLARE_BOTBASE = 'https://dash.cloudflare.com/?to=/:account/application-security/botbase';

function PublicDetails(): JSX.Element {
  const saved = usePreferencesStore((s) => s.preferences.agentIdentity);
  const loaded = usePreferencesStore((s) => s.loaded);
  const [draft, setDraft] = useState(saved);
  useEffect(() => setDraft(saved), [saved]);

  const commit = (field: 'name' | 'description' | 'operator' | 'contact'): void => {
    const value = draft[field].trim();
    if (value === saved[field]) return;
    if (field !== 'contact' && value === '') {
      setDraft(saved);
      return;
    }
    void patchShared('agent identity', { agentIdentity: { ...saved, [field]: value } });
  };

  return (
    <Group label="Public details" testid="settings-identity-details">
      <Row title="Name">
        <input
          type="text"
          aria-label="Agent name"
          data-testid="identity-name"
          value={draft.name}
          disabled={!loaded}
          maxLength={80}
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          onBlur={() => commit('name')}
        />
      </Row>
      <Row title="Description" className="set-row-stack">
        <textarea
          aria-label="Agent description"
          data-testid="identity-description"
          value={draft.description}
          disabled={!loaded}
          maxLength={500}
          rows={2}
          onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          onBlur={() => commit('description')}
        />
      </Row>
      <Row title="Operator">
        <input
          type="text"
          aria-label="Operator"
          data-testid="identity-operator"
          value={draft.operator}
          disabled={!loaded}
          maxLength={200}
          placeholder="Your name or organisation"
          onChange={(event) => setDraft({ ...draft, operator: event.target.value })}
          onBlur={() => commit('operator')}
        />
      </Row>
      <Row title="Operator contact">
        <input
          type="text"
          aria-label="Operator contact"
          data-testid="identity-contact"
          value={draft.contact}
          disabled={!loaded}
          maxLength={200}
          placeholder="name@example.com"
          onChange={(event) => setDraft({ ...draft, contact: event.target.value })}
          onBlur={() => commit('contact')}
        />
      </Row>
    </Group>
  );
}

export function AgentIdentityPage(): JSX.Element {
  const pushError = useUiStore((s) => s.pushError);
  const saved = usePreferencesStore((s) => s.preferences.agentIdentity);
  const { data, error, refetch } = useQuery({
    queryKey: ['web-bot-auth'],
    queryFn: () => api.webBotAuthStatus(),
  });

  const copy = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
    } catch (err) {
      pushError(errorCopy.failed('copy'), { detail: (err as Error).message });
    }
  };

  const available = data?.ready === true;

  return (
    <SettingsPage
      intro="How your agent identifies itself to the websites it visits."
      title="Agent identity"
      testid="settings-identity"
    >
      <Group testid="settings-identity-status">
        {error ? (
          <Row title="Agent identity" sub={(error as Error).message}>
            <button type="button" className="btn" onClick={() => void refetch()}>
              Retry
            </button>
          </Row>
        ) : !data ? (
          <Row title="Agent identity" sub="Checking…" />
        ) : !data.ready ? (
          <Row
            title="Agent identity"
            testid="settings-identity-unavailable"
            sub={data.issue ?? 'Unavailable'}
          />
        ) : (
          <Row
            title="Use agent identity"
            sub={
              saved.enabled
                ? 'Browser requests are signed, so sites can tell they come from your agent.'
                : 'Browser requests are unsigned.'
            }
            testid="identity-enabled-status"
          >
            <Toggle
              checked={saved.enabled}
              onChange={(enabled) =>
                void patchShared('agent identity', {
                  agentIdentity: { ...saved, enabled },
                })
              }
              testid="identity-enabled"
            />
          </Row>
        )}
      </Group>

      {available ? (
        <>
          <PublicDetails />

          <Group label="Register with Cloudflare" testid="identity-cloudflare-values">
            <details className="set-details">
              <summary className="set-row-title">Values for Cloudflare's form</summary>
              <Row title="Bot name" sub={saved.name}>
                <button
                  type="button"
                  className="btn"
                  data-testid="identity-copy-name"
                  onClick={() => void copy(saved.name)}
                >
                  Copy
                </button>
              </Row>
              <Row title="Bot documentation URL" sub={data.agentUrl}>
                <button
                  type="button"
                  className="btn"
                  data-testid="identity-copy-agent"
                  onClick={() => void copy(data.agentUrl)}
                >
                  Copy
                </button>
              </Row>
              <Row title="Operator" sub={saved.operator || 'Add your name under Public details'}>
                {saved.operator ? (
                  <button type="button" className="btn" onClick={() => void copy(saved.operator)}>
                    Copy
                  </button>
                ) : null}
              </Row>
              <Row title="Ownership" sub="I own this bot" />
              <Row title="Short description" sub={saved.description}>
                <button type="button" className="btn" onClick={() => void copy(saved.description)}>
                  Copy
                </button>
              </Row>
              <Row title="Access type" sub="Direct" />
              <Row title="Categories" sub="Agent" />
              <Row title="Content use" sub="Reference" />
              <Row title="Identity attestation method" sub="web_bot_auth" />
              <Row title="Signature URL" sub={data.directoryUrl}>
                <button
                  type="button"
                  className="btn"
                  data-testid="identity-copy-directory"
                  onClick={() => void copy(data.directoryUrl)}
                >
                  Copy
                </button>
              </Row>
              <Row title="Public key" testid="settings-identity-key-id" sub={data.keyId} />
            </details>
            <Row title="Approval" sub="Cloudflare shows it under Submission history.">
              <a
                className="btn btn-primary"
                href={CLOUDFLARE_BOTBASE}
                target="_blank"
                rel="noreferrer"
                data-testid="identity-cloudflare"
              >
                Open Cloudflare
              </a>
            </Row>
          </Group>
        </>
      ) : null}
    </SettingsPage>
  );
}
