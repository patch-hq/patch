// Components under test are rendered without the app's root, so their popovers are drawn where they are
// written instead of in the PopoverHost. `PopoverHost.test.tsx` covers the host itself.
import { vi } from 'vitest';

vi.mock('../../src/components/ui/PopoverHost', async (original) => ({
  ...(await original<typeof import('../../src/components/ui/PopoverHost')>()),
  InPopoverHost: ({ children }: { children: unknown }) => children,
}));
