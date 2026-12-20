import { api } from '@patch/client';
import { vi } from 'vitest';

/** Stand in for these endpoints of the shared client; the rest stay real. */
export function mockClientApi(methods: Partial<Record<keyof typeof api, unknown>>): void {
  for (const [name, fn] of Object.entries(methods)) {
    vi.spyOn(api, name as keyof typeof api).mockImplementation(fn as never);
  }
}
