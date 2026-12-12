import type { JSX } from 'react';
import { WebhooksList } from '../../webhooks/WebhooksList.js';
import { useWebhooksView } from '../../../stores/webhooksViewStore.js';
import { JobsList } from './JobsList.js';

/** The Jobs tab: its jobs, or its webhooks (Jobs | Webhooks). */
export function JobsPage(): JSX.Element {
  const page = useWebhooksView((s) => s.page);
  return page === 'webhooks' ? <WebhooksList /> : <JobsList />;
}
