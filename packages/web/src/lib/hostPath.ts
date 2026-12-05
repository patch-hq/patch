// Where Settings → Hosts opens, with a host selected when one is named.
// Its own module: notification code imports it and must not pull in the stores.

export function hostSettingsPath(hostId?: string): string {
  return hostId ? `/settings/hosts?host=${encodeURIComponent(hostId)}` : '/settings/hosts';
}
