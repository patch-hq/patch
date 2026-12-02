// What the setup window says when something does not work (spec/05 § Desktop
// first run, § Design principles): a sentence in plain words, and what the
// machinery actually reported kept behind a Details disclosure for anyone who
// wants it — never raw installer output or a schema message as the headline.

/** A failure with a sentence for the person and the raw report for the Details. */
export class SetupFailure extends Error {
  readonly detail: string | undefined;
  constructor(message: string, detail?: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SetupFailure';
    this.detail = detail === '' ? undefined : detail;
  }
}

/** What an error says, as a message and optional detail, ready for the window. */
export function describeFailure(e: unknown): { message: string; detail?: string } {
  if (e instanceof SetupFailure) {
    return e.detail === undefined
      ? { message: e.message }
      : { message: e.message, detail: e.detail };
  }
  return { message: e instanceof Error ? e.message : String(e) };
}

/** The host installer ran and did not succeed. */
export function hostInstallFailure(result: {
  exitCode: number | null;
  output: string;
}): SetupFailure {
  return new SetupFailure(
    'Patch couldn’t finish setting up this computer. Try again.',
    `Installing the host failed (${result.exitCode ?? 'did not run'}):\n${result.output.trim()}`,
  );
}

/** The server would not hand over a code for installing the host. */
export function noInstallCodeFailure(raw: string): SetupFailure {
  return new SetupFailure('Patch couldn’t get this computer ready to join. Try again.', raw);
}
