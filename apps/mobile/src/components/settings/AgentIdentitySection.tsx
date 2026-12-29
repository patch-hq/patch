// Settings → Agent identity: whether this server can sign an agent's browser requests (Web Bot
// Auth), and what to enter on Cloudflare's form to have the identity approved.

import type { WebBotAuthStatus } from '@patch/client';
import React from 'react';
import { createAccountStore, useLoadView, waitWords } from '@patch/client';
import { Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { api } from '../../api/rest';
import { Muted, RowValue, SettingsButton, WithSettings } from './ui';
import { Row } from '../ui/Row';
import { reportFailure } from '../../lib/dialogs';

const CLOUDFLARE_BOTBASE = 'https://dash.cloudflare.com/?to=/:account/application-security/botbase';

async function copy(value: string): Promise<void> {
  try {
    await Clipboard.setStringAsync(value);
  } catch (error) {
    reportFailure('copy', error);
  }
}

interface IdentityState {
  status: WebBotAuthStatus | null;
  error: string | null;
  /** When the ask now out began. */
  since: number | null;
  load: () => void;
}

/** One read of the signing status, shared by the status row and the Cloudflare values. Asking again replaces the ask that is out. */
const useIdentityStatus = createAccountStore<IdentityState>((set, get) => ({
  status: null,
  error: null,
  since: null,
  load: () => {
    const since = Date.now();
    set({ error: null, since });
    api.webBotAuthStatus().then(
      (status) => get().since === since && set({ status, since: null }),
      (e: Error) => get().since === since && set({ error: e.message, since: null }),
    );
  },
}));

export function IdentityStatus(): React.ReactElement {
  const { status, error, since, load } = useIdentityStatus();
  const view = useLoadView({ hasValue: status !== null, pending: since !== null, error, since });
  // Opened again, the row says Checking until this read answers, not the last open's answer.
  React.useEffect(() => {
    useIdentityStatus.setState({ status: null });
    useIdentityStatus.getState().load();
  }, []);
  return (
    <>
      <Row
        title="Identity"
        subtitle={
          view === 'waiting' || view === 'slow'
            ? waitWords(view)
            : (error ?? status?.issue ?? undefined)
        }
        testID={
          status && !status.ready ? 'settings-identity-unavailable' : 'settings-identity-ready'
        }
        right={
          view === 'waiting' ? undefined : view === 'failed' || view === 'slow' ? (
            <SettingsButton label="Retry" variant="quiet" onPress={load} />
          ) : (
            <RowValue>{status ? (status.ready ? 'Ready' : 'Unavailable') : 'Checking…'}</RowValue>
          )
        }
      />
      {status?.ready ? (
        <>
          <Row title="Public key" subtitle={status.keyId} testID="settings-identity-key-id" />
          <Row
            title="Key generation"
            subtitle="This server generated one cryptographically random Ed25519 key automatically when it first enabled Web Bot Auth. The private key is encrypted on this server and never leaves it."
            testID="settings-identity-key-generation"
          />
        </>
      ) : null}
    </>
  );
}

/** The values Cloudflare's submission form asks for, each copyable. */
export function IdentityCloudflare(): React.ReactElement | null {
  const status = useIdentityStatus((s) => s.status);
  if (status?.ready !== true) return null;
  return (
    <WithSettings testID="identity-settings">
      {(settings) => {
        const identity = settings.preferences.agentIdentity;
        return (
          <>
            <Row
              title="Bot documentation URL"
              subtitle={status.agentUrl}
              right={
                <SettingsButton
                  testID="identity-copy-agent"
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(status.agentUrl)}
                />
              }
            />
            <Row
              title="Signature URL"
              subtitle={status.directoryUrl}
              right={
                <SettingsButton
                  testID="identity-copy-directory"
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(status.directoryUrl)}
                />
              }
            />

            <Row
              title="Bot name"
              subtitle={identity.name}
              right={
                <SettingsButton
                  testID="identity-copy-name"
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(identity.name)}
                />
              }
            />
            <Row
              title="Bot documentation URL"
              subtitle={status.agentUrl}
              right={
                <SettingsButton
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(status.agentUrl)}
                />
              }
            />
            <Row
              title="Operator"
              subtitle={identity.operator || 'Enter your name or organisation above'}
              right={
                identity.operator ? (
                  <SettingsButton
                    label="Copy"
                    variant="quiet"
                    onPress={() => void copy(identity.operator)}
                  />
                ) : undefined
              }
            />
            <Row title="Ownership" right={<Muted>I own this bot</Muted>} />
            <Row
              title="Short description"
              subtitle={identity.description}
              right={
                <SettingsButton
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(identity.description)}
                />
              }
            />
            <Row title="Access type" right={<Muted>Direct</Muted>} />
            <Row title="Categories" right={<Muted>Agent</Muted>} />
            <Row title="Content use" right={<Muted>Reference</Muted>} />
            <Row title="Identity attestation method" right={<Muted>web_bot_auth</Muted>} />
            <Row
              title="Signature URL"
              subtitle={status.directoryUrl}
              right={
                <SettingsButton
                  label="Copy"
                  variant="quiet"
                  onPress={() => void copy(status.directoryUrl)}
                />
              }
            />
            <Row
              title="Submission"
              right={
                <SettingsButton
                  testID="identity-cloudflare"
                  label="Open Cloudflare"
                  onPress={() => void Linking.openURL(CLOUDFLARE_BOTBASE)}
                />
              }
            />
          </>
        );
      }}
    </WithSettings>
  );
}
