/** What the server can send this surface and no web feature reads. */
export const ignoredByWeb: Readonly<Record<string, string>> = {
  'phone.control': 'only the phone carries these out',
  'host.component_progress':
    'no web screen shows component progress live; the host report carries the state',
  'check.device_requested': 'retired: only an older server sends it',
  'check.device_resolved': 'retired: only an older server sends it',
};
