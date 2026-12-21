/** What the server can send this phone and no phone feature reads. */
export const ignoredByPhone: Readonly<Record<string, string>> = {
  'voice.call': 'this phone reads calls from call.set and call.record',
  'voice.calls': 'this phone reads calls from call.set and call.record',
  'voice.call_ended': 'this phone reads calls from call.set and call.record',
  'host.component_progress':
    'no phone screen shows component progress live; the host report carries the state',
  'patch.files.response': 'files are read over REST on this surface',
  'patch.file_op.response': 'file operations go over REST on this surface',
  'patch.background_task_stats.response':
    'background task stats are read over REST on this surface',
  'patch.models.response': 'models are read over REST on this surface',
  'patch.terminal.command-exit': 'the phone terminal runs a PTY, which reports its own exit',
  'patch.file_changed': 'the phone has no file browser',
  'patch.host_search.result': 'the phone has no file search',
  'patch.host_search.done': 'the phone has no file search',
  'patch.browser_view.clipboard': 'no phone screen has the browser clipboard bridge',
  'meeting.state': 'the phone has no meetings screen',
  'server.move.progress': 'no phone screen shows a server move live',
  notify: 'the desktop channel is for the desktop app; push reaches the phone another way',
  'device.session': 'no phone screen shows physical voice devices',
};
