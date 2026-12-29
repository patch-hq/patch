// The Agent identity pieces no generic row can draw: whether signing is
// available at all, and the values to register the agent with Cloudflare.

import { usePreference, waitWords } from '@patch/client';
import { useQueryView } from '../../lib/useQueryView.js';
import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/rest.js';
import { useUiStore } from '../../stores/uiStore.js';
import { Group, Row } from './ui.js';
import { errorCopy } from '@patch/wire';

const CLOUDFLARE_BOTBASE = 'https://dash.cloudflare.com/?to=/:account/application-security/botbase';

function useWebBotAuth() {
  return useQuery({ queryKey: ['web-bot-auth'], queryFn: () => api.webBotAuthStatus() });
}

/** Whether this server can sign a browser's requests, and why not when it cannot. */
export function IdentityStatusRow(): JSX.Element {
  const read = useWebBotAuth();
  const { data, error } = read;
  const { view, retry } = useQueryView(read, ['web-bot-auth']);
  const enabled = usePreference((p) => p.agentIdentity.enabled);
  if (!data && view === 'waiting') return <Row title="Status" sub={waitWords(view)} />;
  if (error || view === 'slow') {
    return (
      <Row title="Status" sub={error ? (error as Error).message : waitWords(view)}>
        <button type="button" className="btn" onClick={retry}>
          Retry
        </button>
      </Row>
    );
  }
  if (!data) return <Row title="Status" sub={waitWords(view, 'Checking…')} />;
  return data.ready ? (
    <Row
      title="Status"
      sub={
        enabled
          ? 'Browser requests are signed, so sites can tell they come from your agent.'
          : 'Browser requests are unsigned.'
      }
      testid="identity-enabled-status"
    />
  ) : (
    <Row title="Status" testid="settings-identity-unavailable" sub={data.issue ?? 'Unavailable'} />
  );
}

export function IdentityCloudflareGroup(): JSX.Element | null {
  const pushError = useUiStore((s) => s.pushError);
  const saved = usePreference((p) => p.agentIdentity);
  const { data } = useWebBotAuth();
  if (data?.ready !== true) return null;
  const copy = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value);
    } catch (err) {
      pushError(errorCopy.failed('copy'), { detail: err as Error });
    }
  };
  return (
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
  );
}
