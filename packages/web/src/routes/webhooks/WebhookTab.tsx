// One webhook's page: its request log, what listens on it, and its settings. A new webhook is the
// same page before it exists, asking only for a name and a sender.

import { useState, type JSX } from 'react';
import { useAddressList } from './hooks.js';
import { Listening } from './Listening.js';
import { count, justCreated } from './model.js';
import { NewWebhook } from './NewWebhook.js';
import { PageHead } from './PageHead.js';
import { RequestLog, useTodayCount } from './RequestLog.js';
import { Segmented } from './Segmented.js';
import { SettingsTab } from './SettingsTab.js';

const TABS = ['Requests', 'Listening', 'Settings'] as const;
export type WebhookPage = (typeof TABS)[number];

export function WebhookTab({
  addressId,
  tabId,
}: {
  addressId: string;
  tabId: string;
}): JSX.Element {
  if (addressId === 'new') return <NewWebhook tabId={tabId} />;
  return <Existing addressId={addressId} />;
}

function Existing({ addressId }: { addressId: string }): JSX.Element {
  const { addresses, loaded } = useAddressList();
  const address = addresses.find((a) => a.id === addressId);
  const [tab, setTab] = useState<WebhookPage>(justCreated.has(addressId) ? 'Settings' : 'Requests');
  const today = useTodayCount({ address: addressId });
  if (loaded && !address) {
    return (
      <main className="jl-page wh-page" data-testid="wh-gone">
        <p className="jl-empty">This webhook no longer exists</p>
      </main>
    );
  }
  return (
    <main className="jl-page wh-page" data-testid="wh-page">
      <PageHead
        crumb="Webhooks"
        title={address?.name ?? ''}
        aside={tab === 'Requests' && today !== undefined ? `${count(today)} today` : undefined}
      />
      <Segmented
        label="Webhook page"
        options={TABS}
        value={tab}
        onChange={(t) => setTab(t)}
        testId="wh-tabs"
      />
      {tab === 'Requests' ? <RequestLog of={{ address: addressId }} /> : null}
      {tab === 'Listening' && address ? (
        <Listening on={{ kind: 'address', id: addressId, groups: address.groups ?? [] }} />
      ) : null}
      {tab === 'Settings' && address ? <SettingsTab address={address} /> : null}
    </main>
  );
}
