import { type SettingsChangedEvent } from '@patch/wire';

/** What a settings write answers with: the committed shared state. */
export type SharedState = Omit<SettingsChangedEvent, 'type'>;
