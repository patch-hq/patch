import type { WireEvent } from '@patch/wire';

/**
 * Frames a host sends that no surface is ever shown: they are answered to the
 * one caller that asked (over REST or a server-side bridge), carry credentials
 * or whole files that must not fan out, or are the record's and the status's
 * own bookkeeping.
 */
export const NEVER_RELAYED: ReadonlySet<WireEvent['type']> = new Set([
  'patch.artifact.publish_request',
  'patch.artifact.publish_response',
  'patch.pad.request',
  'patch.pad.response',
  'patch.accounts.request',
  'patch.accounts.response',
  // A chat's webhook tools: secrets ride on the reply, and only the asking host may read it.
  'patch.webhooks.request',
  'patch.webhooks.response',
  'patch.api.request',
  'patch.api.response',
  'patch.events.subscribe',
  'patch.events.unsubscribe',
  'patch.events.event',
  'patch.host_files.response',
  'patch.mcp_app.response',
  'patch.aws_profile_check.response',
  'credential.request',
  'credential.usage_probe',
  'host.account_spend',
  'host.memory_sync',
  'host.memory_up',
  'host.record_import',
  'chat.turn_started',
  'chat.turn_ended',
  // Their credential values stay server-side; surfaces learn the outcome from `settings.changed`.
  'settings.applied',
  'settings.secret_update',
  'settings.account_signed_in',
  'web_bot_auth.sign_request',
  'web_bot_auth.sign_response',
  // Consumed by the host-health tracker, which explains a host going offline.
  'host.health',
  // Only phones carry it out, and only the notifications area may send it to them, after its checks.
  'phone.control',
]);
