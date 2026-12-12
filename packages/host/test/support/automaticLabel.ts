// The label the host puts in front of a message the person did not write (spec/04 § Messages not
// from the person). Tests about something else read the prompt without it; the label itself is
// pinned by automatic-label.test.ts and session-origin-labels.test.ts.

const LABEL = /^An automatic message(?: \([^\n]*\))?(?: arrived while you were working)?:\n\n/;
const COMMAND = /^\/[A-Za-z0-9][\w:-]* /;

/** The prompt as the agent would read it without the automatic-message label (a leading /command stays first). */
export function withoutLabel(prompt: string): string {
  const cmd = COMMAND.exec(prompt)?.[0];
  if (cmd !== undefined && LABEL.test(prompt.slice(cmd.length))) {
    return cmd + prompt.slice(cmd.length).replace(LABEL, '');
  }
  return prompt.replace(LABEL, '');
}
