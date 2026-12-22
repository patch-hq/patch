// The account's preferences are held by the app from its first screen, so a test starts with them
// held, and nothing else of the account's. Imported lazily: a static import would load the store
// before each test file's vi.mock.
import { beforeEach } from 'vitest';

export async function resetPreferences(): Promise<void> {
  const { usePreferencesStore } = await import('@patch/client');
  const { DEFAULT_SHARED_SETTINGS } = await import('@patch/wire');
  usePreferencesStore.getState().forget();
  usePreferencesStore.setState({ preferences: DEFAULT_SHARED_SETTINGS });
}

beforeEach(resetPreferences);
