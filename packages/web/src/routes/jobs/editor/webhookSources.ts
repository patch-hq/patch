// The "Source" choices of a webhook trigger. A source is a way of verifying
// who is calling, plus what one chat per item should be keyed on.

import type { JobTrigger, WebhookScheme } from '@patch/wire/jobs';

export type WebhookSource = 'github' | 'stripe' | 'todoist' | 'homeassistant' | 'tap' | 'other';

export interface SourceInfo {
  label: string;
  /** The scheme the source pins; `other` lets the user pick. */
  scheme?: WebhookScheme;
  /** What "One chat per …" is keyed on, as a template over the payload. */
  item?: { label: string; key: string };
}

export const WEBHOOK_SOURCES: Record<WebhookSource, SourceInfo> = {
  github: { label: 'GitHub', scheme: 'github' },
  stripe: { label: 'Stripe', scheme: 'stripe' },
  todoist: {
    label: 'Todoist',
    scheme: 'todoist',
    item: { label: 'Todoist task', key: '{{payload.event_data.id}}' },
  },
  homeassistant: { label: 'Home Assistant', scheme: 'bearer' },
  tap: { label: "Another job's webhook" },
  other: { label: 'Other' },
};

/** Schemes `Other` offers. */
export const OTHER_SCHEMES: ReadonlyArray<WebhookScheme> = ['none', 'bearer', 'hmac-sha256'];

export function sourceOf(trigger: JobTrigger): WebhookSource {
  if (trigger.type === 'tap') return 'tap';
  if (trigger.type !== 'webhook') return 'other';
  switch (trigger.scheme) {
    case 'github':
    case 'stripe':
    case 'todoist':
      return trigger.scheme;
    case 'bearer':
      return 'homeassistant';
    default:
      return 'other';
  }
}

/** The trigger that choosing `source` gives, keeping the secret when the scheme still needs one. */
export function triggerForSource(source: WebhookSource, previous: JobTrigger): JobTrigger {
  if (source === 'tap')
    return { type: 'tap', jobId: previous.type === 'tap' ? previous.jobId : '' };
  const scheme = WEBHOOK_SOURCES[source].scheme ?? 'none';
  const secret = previous.type === 'webhook' ? previous.secret : undefined;
  return {
    type: 'webhook',
    scheme,
    ...(scheme !== 'none' && secret !== undefined ? { secret } : {}),
  };
}
