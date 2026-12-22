// The status line under a file (spec/15 § Files): one thing at a time, the most pressing first.

export interface StatusInput {
  error: string | null;
  saveError: string | null;
  conflict: boolean;
  saving: boolean;
  dirty: boolean;
  /** The chat editing the file now, when an agent is. */
  agent: string | null;
}

export interface FileStatusLine {
  text: string;
  /** Needs the user's eye: drawn in the warning colour. */
  problem: boolean;
  /** An agent is writing: drawn with the live dot. */
  live: boolean;
}

export function fileStatus(s: StatusInput): FileStatusLine {
  if (s.saveError) return { text: `Not saved: ${s.saveError}`, problem: true, live: false };
  if (s.error) return { text: `Not read: ${s.error}`, problem: true, live: false };
  if (s.conflict) {
    return { text: 'Changed on disk — the differences are shown', problem: true, live: false };
  }
  if (s.agent) return { text: `${s.agent} is editing this file`, problem: false, live: true };
  if (s.saving) return { text: 'Saving…', problem: false, live: false };
  return { text: s.dirty ? 'Unsaved' : 'Saved', problem: false, live: false };
}
