/** Codes the server uses for "not now": the host or link is away or restarting, so the change is held, not refused. */
export const TRY_LATER_CODES: readonly string[] = [
  'daemon_unavailable',
  'daemon_timeout',
  'host_offline',
  'host_timeout',
  'host_restarting',
  'device_offline',
  'device_timeout',
];
