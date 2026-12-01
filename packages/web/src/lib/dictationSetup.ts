// The one place that opens dictation's setup window. The window itself is built
// separately (spec/07 § Dictation setup); until it exists this takes the person
// to Settings → Dictation, where the same engines are chosen.
//
// TODO: open the setup window here once it lands.

export const DICTATION_SETUP_PATH = '/settings/dictation';

export function openDictationSetup(navigate: (to: string) => void): void {
  navigate(DICTATION_SETUP_PATH);
}
