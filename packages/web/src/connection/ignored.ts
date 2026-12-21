/** What the server can send this surface and no web feature reads. */
export const ignoredByWeb: Readonly<Record<string, string>> = {
  'voice.call': 'this surface reads calls from call.set and call.record',
  'voice.calls': 'this surface reads calls from call.set and call.record',
  'voice.call_ended': 'this surface reads calls from call.set and call.record',
  'phone.control': 'only the phone carries these out',
  'host.component_progress':
    'no web screen shows component progress live; the host report carries the state',
  'patch.files.response': 'files are read over REST on this surface',
  'patch.file_op.response': 'file operations go over REST on this surface',
  'patch.background_task_stats.response':
    'background task stats are read over REST on this surface',
  'patch.models.response': 'models are read over REST on this surface',
};
