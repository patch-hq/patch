/** What the server can send this phone and no phone feature reads. */
export const ignoredByPhone: Readonly<Record<string, string>> = {
  'host.component_progress':
    'no phone screen shows component progress live; the host report carries the state',
  'patch.terminal.command-exit': 'the phone terminal runs a PTY, which reports its own exit',
  'patch.browser_view.clipboard': 'no phone screen has the browser clipboard bridge',
  'meeting.state': 'the phone has no meetings screen',
  notify: 'the desktop channel is for the desktop app; push reaches the phone another way',
  'device.session': 'no phone screen shows physical voice devices',
  'check.device_requested': 'retired: only an older server sends it',
  'check.device_resolved': 'retired: only an older server sends it',
};
